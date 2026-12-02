// AWS SSM tunnel against a fake `aws` (src/main/fake-aws.mjs), forwarding to the Docker MySQL and ClickHouse. Run with:
//   MYSQL_TEST_PORT=3307 node --import ./scripts/ts-resolve.mjs src/main/ssm.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as db from './db'
import * as ch from './clickhouse'
import * as ssm from './ssm'
import { DEFAULT_SSH, type ConnConfig, type ResultSet } from '../shared/types'

const fake = join(import.meta.dirname, 'fake-aws.mjs')
ssm.aws.cmd = process.execPath
ssm.aws.prefix = [fake]
const logFile = join(mkdtempSync(join(tmpdir(), 'ssm-')), 'log.txt')
process.env.FAKE_LOG = logFile
const lines = (re: RegExp): string[] => {
  try {
    return readFileSync(logFile, 'utf8')
      .split('\n')
      .filter((l) => re.test(l))
  } catch {
    return []
  }
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (f: () => boolean, ms = 8000): Promise<void> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100)))
    if (f()) return
  assert.fail('timed out')
}

const cfg: ConnConfig = {
  id: 'm',
  name: 'm',
  color: '',
  // not reachable from here: only the tunnel can get there
  host: 'db.internal.example',
  port: 3306,
  user: 'root',
  password: 'rootpw',
  savePassword: false,
  database: '',
  compress: false,
  connectTimeout: 10,
  initCommands: '',
  ssl: { enabled: false, ca: '', cert: '', key: '', cipher: '', verify: false },
  ssh: DEFAULT_SSH,
  ssm: { enabled: true, instance: 'fp-db-tunnel', profile: 'prof', region: 'us-west-1' }
}

// --- MySQL through the tunnel, one tunnel for two connections ---
process.env.FAKE_TARGET_PORT = process.env.MYSQL_TEST_PORT ?? '3307'
ssm.timing.keepAlive = 300 // read when a connection opens
const a = await db.openSession(cfg)
assert.match(a.serverVersion, /^\d+\./)
const b = await db.openSession(cfg)
assert.equal(lines(/^start /).length, 1, 'both connections share one tunnel')
assert.equal(lines(/^ec2 /).length, 1)
const start = lines(/^start /)[0]
assert.match(start, /--profile prof/)
assert.match(start, /--region us-west-1/)
assert.match(start, /host=db\.internal\.example,portNumber=3306,localPortNumber=\d+/)
assert.match(lines(/^ec2 /)[0], /Name=tag:Name,Values=fp-db-tunnel/)
const sel = (await db.query(a.sessionId, 'SELECT 1+1')).results[0] as ResultSet
assert.equal(String(sel.rows[0][0]), '2')
db.closeSession(a.sessionId)
// the other connection keeps working
assert.equal(
  String(((await db.query(b.sessionId, 'SELECT 2')).results[0] as ResultSet).rows[0][0]),
  '2'
)

// --- a tunnel that dies is started again by reconnect ---
const plugin = Number(lines(/^plugin /)[0].split(' ')[1])
process.kill(plugin)
await until(() => !alive(plugin))
// nobody queries: the keep-alive ping notices and brings the tunnel back
await until(() => lines(/^start /).length === 2)
// the new tunnel is still being connected for a moment: wait for the session to answer again
let back = false
await until(() => {
  void db.query(b.sessionId, 'SELECT 3').then(
    () => (back = true),
    () => {}
  )
  return back
}, 15000)

// --- ClickHouse through its own tunnel ---
process.env.FAKE_TARGET_PORT = process.env.CH_TEST_PORT ?? '8123'
const chCfg: ConnConfig = {
  ...cfg,
  kind: 'clickhouse',
  host: 'ch.internal.example',
  port: 8123,
  user: 'default',
  password: process.env.CH_TEST_PW ?? 'chpw'
}
const c = await ch.openSession(chCfg, async () => assert.fail('no ssh'))
assert.match(c.serverVersion, /^ClickHouse /)
assert.equal(lines(/^start /).length, 3)
ch.closeSession(c.sessionId)

// --- closing everything leaves no process behind (the plugin is a child of aws) ---
const pids = lines(/^plugin /).map((l) => Number(l.split(' ')[1]))
db.closeAll()
await until(() => pids.every((p) => !alive(p)))

// --- an expired login shows the AWS error and the hint ---
process.env.FAKE_FAIL = 'expired'
await assert.rejects(
  db.openSession({ ...cfg, host: 'other.example' }),
  /ExpiredToken[\s\S]*use-mfa/
)
await assert.rejects(
  ch.openSession({ ...chCfg, host: 'other.example' }, async () => assert.fail()),
  /ExpiredToken/
)
delete process.env.FAKE_FAIL

// --- an unknown instance name ---
ssm.aws.cmd = process.execPath
console.log('ssm tests passed')
process.exit(0)
