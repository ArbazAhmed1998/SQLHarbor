// ClickHouse backend against a real server. Run with:
//   CH_TEST_URL=1 CH_TEST_PORT=8123 CH_TEST_PW=chpw node --import ./scripts/ts-resolve.mjs src/main/clickhouse.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ch from './clickhouse'
import * as tools from './tools'
import { DEFAULT_EXPORT } from '../shared/exportFormat'
import { DEFAULT_SSH, type ConnConfig, type ResultSet } from '../shared/types'

const cfg: ConnConfig = {
  id: 'c',
  kind: 'clickhouse',
  name: 'c',
  color: '',
  host: '127.0.0.1',
  port: Number(process.env.CH_TEST_PORT ?? 8123),
  user: 'default',
  password: process.env.CH_TEST_PW ?? '',
  savePassword: false,
  database: '',
  compress: false,
  connectTimeout: 10,
  initCommands: '',
  ssl: { enabled: false, ca: '', cert: '', key: '', cipher: '', verify: false },
  ssh: DEFAULT_SSH
}
const noSsh = async (): Promise<never> => {
  throw new Error('no ssh in this test')
}
const info = await ch.openSession(cfg, noSsh)
const id = info.sessionId
assert.match(info.serverVersion, /^ClickHouse \d+/)
const rows = async (sql: string): Promise<unknown[][]> =>
  ((await ch.query(id, sql)).results[0] as ResultSet).rows

await ch.query(id, 'DROP DATABASE IF EXISTS sqlharbor_t')
await ch.query(id, 'CREATE DATABASE sqlharbor_t')
assert.ok((await ch.databases(id)).includes('sqlharbor_t'))
await ch.query(id, 'USE sqlharbor_t')
await ch.query(
  id,
  `CREATE TABLE ev (id UInt64, name Nullable(String), tags Array(String), at DateTime, big UInt64) ENGINE = MergeTree ORDER BY id;`
)
await ch.query(id, 'CREATE VIEW ev_v AS SELECT id FROM ev')
await ch.query(
  id,
  "INSERT INTO ev VALUES (1, 'a', ['x','y'], '2026-01-02 03:04:05', 18446744073709551615), (2, NULL, [], '2026-01-03 00:00:00', 7)"
)

// rows come back as strings / numbers / NULL; 64-bit values stay exact, arrays become JSON
const r = await rows('SELECT * FROM ev ORDER BY id')
assert.deepEqual(r[0], ['1', 'a', '["x","y"]', '2026-01-02 03:04:05', '18446744073709551615'])
assert.equal(r[1][1], null)

// the tree
const o = await ch.objects(id, 'sqlharbor_t')
assert.deepEqual(o.tables, ['ev'])
assert.deepEqual(o.views, ['ev_v'])
const cols = await ch.columns(id, 'sqlharbor_t', 'ev')
assert.equal(cols[0].key, 'PRI')
assert.equal(cols[1].nullable, true)
assert.deepEqual((await ch.indexes(id, 'sqlharbor_t', 'ev'))[0], {
  name: 'PRIMARY',
  unique: false,
  columns: ['id']
})
assert.deepEqual((await ch.allColumns(id, 'sqlharbor_t')).ev.slice(0, 2), ['id', 'name'])
assert.match(await ch.objectDdl(id, 'sqlharbor_t', 'ev'), /CREATE TABLE sqlharbor_t\.ev/)

// Table Data: paging, filter, sort, count; a trailing ; and a trailing comment are fine
const page = (await ch.tableData(id, 'sqlharbor_t', 'ev', 1, 1, '', { col: 'id', dir: 'ASC' }))
  .results[0] as ResultSet
assert.equal(page.rows[0][0], '2')
assert.equal(await ch.tableCount(id, 'sqlharbor_t', 'ev', 'id > 1'), 1)
assert.equal((await rows('SELECT 1 -- note\n;'))[0][0], 1)
assert.equal((await rows('SELECT 1\nLIMIT 0, 1000'))[0][0], 1)

// commands, errors, USE
const w = (await ch.query(id, "INSERT INTO ev VALUES (3, 'c', [], now(), 1)")).results[0]
assert.equal(w.kind, 'ok')
await assert.rejects(ch.query(id, 'SELECT * FROM nope'), /Error Code: 60/)
await assert.rejects(ch.useDatabase(id, 'no_such_db'), /does not exist/)

// Stop kills a long query
const slow = ch
  .query(id, 'SELECT sleep(3), count() FROM numbers(10) SETTINGS max_block_size = 1')
  .catch((e) => e)
await new Promise((res) => setTimeout(res, 400))
await ch.cancel(id)
assert.ok((await slow) instanceof Error)

// export streams every row, with the chosen fields
const dir = mkdtempSync(join(tmpdir(), 'ch-'))
const f = join(dir, 'e.csv')
const n = await tools.exportQuery(
  id,
  'SELECT id, name FROM ev ORDER BY id',
  { ...DEFAULT_EXPORT, fields: ['id'] },
  f,
  () => {}
)
assert.equal(n, 3)
assert.equal(readFileSync(f, 'utf8').trim().split(/\r?\n/).length, 4)
assert.deepEqual((await tools.describeQuery(id, 'SELECT id, name FROM ev')).columns, ['id', 'name'])

// MySQL-only features say so instead of crashing
await assert.rejects(tools.tableDef(id, 'sqlharbor_t', 'ev'), /not available for ClickHouse/)

await ch.query(id, 'DROP DATABASE sqlharbor_t')
ch.closeSession(id)
console.log('clickhouse: all tests passed')
