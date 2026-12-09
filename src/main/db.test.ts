// Integration self-check against a real MySQL. Run with:
//   MYSQL_TEST_PORT=3307 MYSQL_TEST_PW=rootpw MYSQL_TEST_CERTS=<dir with ca.pem, client-*.pem> node src/main/db.test.ts
import assert from 'node:assert/strict'
import { join } from 'node:path'
import * as db from './db.ts'
import type { ConnConfig, ResultSet } from '../shared/types'

const certs = process.env.MYSQL_TEST_CERTS ?? ''
const base: ConnConfig = {
  id: 't',
  name: 't',
  color: '',
  host: '127.0.0.1',
  port: Number(process.env.MYSQL_TEST_PORT ?? 3306),
  user: 'root',
  password: process.env.MYSQL_TEST_PW ?? '',
  savePassword: false,
  database: '',
  compress: false,
  connectTimeout: 10,
  initCommands: '',
  ssl: { enabled: false, ca: '', cert: '', key: '', cipher: '', verify: false },
  ssh: {
    enabled: false,
    host: '',
    port: 22,
    user: '',
    auth: 'password',
    password: '',
    privateKey: '',
    passphrase: ''
  }
}

// buildSsl
assert.equal(db.buildSsl(base.ssl), undefined)
assert.deepEqual(db.buildSsl({ ...base.ssl, enabled: true }), {
  ca: undefined,
  cert: undefined,
  key: undefined,
  ciphers: undefined,
  rejectUnauthorized: false
})

// plain connection: rows, OK packets, CALL multi-results, cell conversion, USE tracking
const plain = await db.openSession({ ...base, ssl: { ...base.ssl } })
const id = plain.sessionId
await db.query(id, 'USE testdb')
// reset the fixture rows (UI walkthroughs edit them)
await db.query(id, 'DROP TABLE IF EXISTS people, people_copy')
await db.query(
  id,
  'CREATE TABLE people (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(50), born DATE, avatar BLOB, meta JSON)'
)
await db.query(
  id,
  "INSERT INTO people (name, born, avatar, meta) VALUES ('Ann', '1990-01-02', x'0102', JSON_OBJECT('a', 1)), ('Bob', NULL, NULL, NULL)"
)
// a huge SELECT is read only up to the cap; the server stops sending and the session stays usable
{
  // n rows without WITH RECURSIVE, which MySQL 5.7 does not have: digits cross-joined up to 10,000
  const digits = '(SELECT 0 d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)'
  const gen = (n: number): string =>
    `SELECT n FROM (SELECT a.d + b.d * 10 + c.d * 100 + e.d * 1000 + 1 AS n FROM ${digits} a, ${digits} b, ${digits} c, ${digits} e) t WHERE n <= ${n} ORDER BY n`
  const was = { ...db.resultCap }
  db.resultCap.rows = 100
  const big = (await db.query(id, gen(1000))).results[0] as ResultSet
  assert.equal(big.rows.length, 100)
  assert.equal(big.truncated, 100)
  const exact = (await db.query(id, gen(50))).results[0] as ResultSet
  assert.equal(exact.rows.length, 50)
  assert.equal(exact.truncated, undefined)
  // a comment in front does not hide the SELECT; SELECT … INTO is an OK packet, not rows
  assert.equal(((await db.query(id, `/* c */ ${gen(500)}`)).results[0] as ResultSet).truncated, 100)
  assert.equal((await db.query(id, 'SELECT 1 INTO @cap_test')).results[0].kind, 'ok')
  db.resultCap.rows = was.rows
  db.resultCap.chars = 2000
  const wide = (await db.query(id, `SELECT REPEAT('x', 400) AS w FROM (${gen(100)}) u`))
    .results[0] as ResultSet
  assert.ok(wide.truncated && wide.rows.length < 100, 'cut by size')
  db.resultCap.chars = was.chars
  // a BIGINT literal is a string on MySQL; MariaDB types a small literal as INT and sends a number
  assert.equal(String(((await db.query(id, 'SELECT 7')).results[0] as ResultSet).rows[0][0]), '7')
}
let r = await db.query(id, 'SELECT id, name, born, avatar, meta FROM people ORDER BY id')
assert.equal(r.database, 'testdb')
const set = r.results[0] as ResultSet
assert.deepEqual(
  set.columns.map((c) => c.name),
  ['id', 'name', 'born', 'avatar', 'meta']
)
assert.deepEqual(set.rows[0], [1, 'Ann', '1990-01-02', '0x0102', '{"a": 1}'])
assert.deepEqual(set.rows[1], [2, 'Bob', null, null, null])
r = await db.query(id, 'UPDATE people SET name = name WHERE id > 0')
assert.equal(r.results[0].kind, 'ok')
await db.query(id, 'DROP PROCEDURE IF EXISTS p2')
await db.query(id, 'CREATE PROCEDURE p2() BEGIN SELECT 1 AS a; SELECT 2 AS b; END')
r = await db.query(id, 'CALL p2()')
assert.deepEqual(
  r.results.map((x) => x.kind),
  ['rows', 'rows', 'ok']
)
await assert.rejects(db.query(id, 'SELEC 1'), /Error Code: 1064/)
assert.ok((await db.objects(id, 'testdb')).tables.includes('people'))
assert.deepEqual((await db.objects(id, 'testdb')).procedures, ['p2'])
{
  const t = await db.tables(id, 'testdb')
  assert.ok(t.tables.includes('people') && !('procedures' in t))
  // overlapping identical requests share one run
  const [a, b] = await Promise.all([db.objects(id, 'testdb'), db.objects(id, 'testdb')])
  assert.deepEqual(a, b)
}
assert.equal((await db.indexes(id, 'testdb', 'people'))[0].name, 'PRIMARY')
assert.equal((await db.columns(id, 'testdb', 'people'))[0].key, 'PRI')
assert.equal((await db.tableData(id, 'testdb', 'people', 1, 10)).results.length, 1)
assert.equal(await db.tableCount(id, 'testdb', 'people'), 2)
assert.deepEqual((await db.allColumns(id, 'testdb')).people.slice(0, 2), ['id', 'name'])

// cancel a long query from a second connection
// the handler is attached at once: MariaDB can end the statement before the cancel call returns
const slow = db.query(id, 'SELECT SLEEP(20)').catch((e: Error) => e)
await new Promise((res) => setTimeout(res, 500))
await db.cancel(id)
// SLEEP returns 1 when interrupted on MySQL (BIGINT -> string); MariaDB ends the statement with error 1317
const slowRes = await slow
if (slowRes instanceof Error) assert.match(slowRes.message, /interrupted/i)
else assert.deepEqual((slowRes.results[0] as ResultSet).rows[0], ['1'])
// grid edits: insert / update (by primary key) / delete, NULL, DEFAULT, binary
await db.query(id, 'DROP TABLE IF EXISTS edits, edits_copy, edits_nokey')
await db.query(
  id,
  "CREATE TABLE edits (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20) DEFAULT 'dflt', bin VARBINARY(10))"
)
let ap = await db.applyChanges(id, 'testdb', 'edits', [
  { type: 'insert', values: { name: "O'Brien", bin: { hex: '00ff' } } },
  { type: 'insert', values: { name: { default: true } } },
  { type: 'insert', values: {} }
])
assert.deepEqual([ap.applied, ap.error], [3, ''])
ap = await db.applyChanges(id, 'testdb', 'edits', [
  {
    type: 'update',
    key: { where: { id: 2 }, limit1: false },
    set: { name: null, bin: { base64: 'AQI=' } }
  },
  { type: 'delete', key: { where: { id: 3 }, limit1: false } }
])
assert.equal(ap.error, '')
r = await db.query(id, 'SELECT id, name, bin FROM edits ORDER BY id')
assert.deepEqual((r.results[0] as ResultSet).rows, [
  [1, "O'Brien", '0x00FF'],
  [2, null, '0x0102']
])
// a row that no longer matches is reported, and the batch stops there
ap = await db.applyChanges(id, 'testdb', 'edits', [
  { type: 'update', key: { where: { id: 1 }, limit1: false }, set: { name: 'x' } },
  { type: 'delete', key: { where: { id: 99 }, limit1: false } },
  { type: 'delete', key: { where: { id: 1 }, limit1: false } }
])
assert.equal(ap.applied, 1)
assert.match(ap.error, /Row not found/)
// table without a key: WHERE on every column + LIMIT 1, NULL compared with IS NULL
await db.query(id, 'CREATE TABLE edits_nokey (a INT, b VARCHAR(5))')
await db.query(id, "INSERT INTO edits_nokey VALUES (1, NULL), (1, NULL), (2, 'z')")
ap = await db.applyChanges(id, 'testdb', 'edits_nokey', [
  { type: 'update', key: { where: { a: 1, b: null }, limit1: true }, set: { b: 'y' } }
])
assert.equal(ap.error, '')
assert.match(ap.statements[0], /WHERE `a` = 1 AND `b` IS NULL LIMIT 1$/)
r = await db.query(id, "SELECT COUNT(*) FROM edits_nokey WHERE b = 'y'")
assert.deepEqual((r.results[0] as ResultSet).rows[0], ['1'])
assert.equal(
  await db.fetchCell(id, 'testdb', 'edits', 'bin', { where: { id: 2 }, limit1: false }),
  'AQI='
)
// Table Data filter
assert.equal(await db.tableCount(id, 'testdb', 'edits_nokey', 'a = 1'), 2)

// Duplicate Table: indexes, FK skipped, CHECK renamed, generated column, triggers, column subset
await db.query(id, 'DROP TABLE IF EXISTS dup_fk_copy, dup_fk_part, dup_fk, dup_pair') // left by a failed earlier run
await db.query(id, 'DROP TABLE IF EXISTS dup_src, dup_full, dup_struct, dup_part, dup_parent')
await db.query(id, 'CREATE TABLE dup_parent (id INT PRIMARY KEY)')
await db.query(id, 'INSERT INTO dup_parent VALUES (1)')
await db.query(
  id,
  `CREATE TABLE dup_src (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(20) NOT NULL,
    parent INT,
    total INT GENERATED ALWAYS AS (COALESCE(parent, 0) * 2) STORED,
    UNIQUE KEY uq_name (name),
    CONSTRAINT fk_parent FOREIGN KEY (parent) REFERENCES dup_parent (id),
    CONSTRAINT chk_name CHECK (name <> '')
  )`
)
await db.query(id, "INSERT INTO dup_src (name, parent) VALUES ('a', 1), ('b', NULL)")
await db.query(id, 'DROP TRIGGER IF EXISTS trg_upper')
await db.query(
  id,
  'CREATE TRIGGER trg_upper BEFORE INSERT ON dup_src FOR EACH ROW SET NEW.name = UPPER(NEW.name)'
)
const full = { columns: [], indexes: true, triggers: true, data: true }
await db.duplicateTable(id, 'testdb', 'dup_src', { ...full, newName: 'dup_full' })
r = await db.query(id, 'SELECT id, name, parent, total FROM dup_full ORDER BY id')
assert.deepEqual((r.results[0] as ResultSet).rows, [
  [1, 'a', 1, 2],
  [2, 'b', null, 0]
])
await db.query(id, "INSERT INTO dup_full (name) VALUES ('c')") // copied trigger + auto_increment
r = await db.query(id, 'SELECT name FROM dup_full WHERE id = 3')
assert.deepEqual((r.results[0] as ResultSet).rows[0], ['C'])
assert.deepEqual(
  (await db.indexes(id, 'testdb', 'dup_full')).map((i) => i.name),
  ['PRIMARY', 'uq_name', 'fk_parent'] // the FK's index is copied, the FK constraint is not
)
assert.deepEqual((await db.objects(id, 'testdb')).triggers.sort(), [
  'trg_upper',
  'trg_upper_dup_full'
])
await db.duplicateTable(id, 'testdb', 'dup_src', {
  newName: 'dup_struct',
  columns: [],
  indexes: false,
  triggers: false,
  data: false
})
assert.equal(await db.tableCount(id, 'testdb', 'dup_struct'), 0)
assert.deepEqual(await db.indexes(id, 'testdb', 'dup_struct'), [])
await db.duplicateTable(id, 'testdb', 'dup_src', {
  newName: 'dup_part',
  columns: ['name', 'parent'],
  indexes: true,
  triggers: false,
  data: true
})
assert.deepEqual(
  (await db.columns(id, 'testdb', 'dup_part')).map((c) => c.name),
  ['name', 'parent']
)
assert.equal(await db.tableCount(id, 'testdb', 'dup_part'), 2)
await assert.rejects(
  db.duplicateTable(id, 'testdb', 'dup_src', { ...full, newName: 'dup_full' }),
  /already exists/
)

// Duplicate Table with foreign keys: same rules, added after the data, a self reference follows the copy
await db.query(id, 'DROP TABLE IF EXISTS dup_fk_copy, dup_fk_part, dup_fk, dup_pair')
await db.query(id, 'CREATE TABLE dup_pair (a INT, b INT, PRIMARY KEY (a, b))')
await db.query(id, 'INSERT INTO dup_pair VALUES (1, 1)')
await db.query(
  id,
  `CREATE TABLE dup_fk (
    id INT PRIMARY KEY, p INT, a INT, b INT, boss INT,
    CONSTRAINT fk_one FOREIGN KEY (p) REFERENCES dup_parent (id) ON DELETE CASCADE ON UPDATE SET NULL,
    CONSTRAINT fk_two FOREIGN KEY (a, b) REFERENCES dup_pair (a, b),
    CONSTRAINT fk_self FOREIGN KEY (boss) REFERENCES dup_fk (id)
  )`
)
await db.query(id, 'INSERT INTO dup_fk VALUES (1, 1, 1, 1, NULL), (2, 1, 1, 1, 1)')
const fkRows = async (t: string): Promise<unknown[][]> =>
  (
    (await db.query(
      id,
      `SELECT CONSTRAINT_NAME, REFERENCED_TABLE_NAME, DELETE_RULE, UPDATE_RULE
         FROM information_schema.REFERENTIAL_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = 'testdb' AND TABLE_NAME = '${t}' ORDER BY REFERENCED_TABLE_NAME`
    )).results[0] as ResultSet
  ).rows
await db.duplicateTable(id, 'testdb', 'dup_fk', { ...full, triggers: false, foreignKeys: true, newName: 'dup_fk_copy' })
const copied = await fkRows('dup_fk_copy')
assert.deepEqual(
  // MySQL 5.7 and MariaDB call the default rule RESTRICT: the same behaviour as NO ACTION
  copied.map((r) => [r[1], ...[r[2], r[3]].map((x) => (x === 'RESTRICT' ? 'NO ACTION' : x))]),
  [
    ['dup_fk_copy', 'NO ACTION', 'NO ACTION'], // the self reference now points at the copy
    ['dup_pair', 'NO ACTION', 'NO ACTION'],
    ['dup_parent', 'CASCADE', 'SET NULL']
  ]
)
assert.ok(copied.every((r) => String(r[0]).startsWith('dup_fk_copy_ibfk_')), 'the server names the new constraints')
assert.equal(await db.tableCount(id, 'testdb', 'dup_fk_copy'), 2)
assert.deepEqual((await fkRows('dup_fk')).length, 3, 'the original keeps its keys')
// without the option, no keys; with only some columns, only the keys that still have all theirs
await db.duplicateTable(id, 'testdb', 'dup_fk', { ...full, triggers: false, newName: 'dup_fk_part' })
assert.equal((await fkRows('dup_fk_part')).length, 0)
await db.query(id, 'DROP TABLE dup_fk_part')
await db.duplicateTable(id, 'testdb', 'dup_fk', {
  ...full,
  triggers: false,
  foreignKeys: true,
  columns: ['id', 'p', 'boss'],
  newName: 'dup_fk_part'
})
assert.deepEqual((await fkRows('dup_fk_part')).map((r) => r[1]), ['dup_fk_part', 'dup_parent'])
await db.query(id, 'DROP TABLE IF EXISTS dup_fk_copy, dup_fk_part, dup_fk, dup_pair')
assert.equal(
  db.copyTriggerSql(
    'CREATE DEFINER=`root`@`%` TRIGGER `t1` AFTER UPDATE ON `src` FOR EACH ROW SET @x = 1',
    'd',
    't1_new',
    'new'
  ),
  'CREATE TRIGGER `d`.`t1_new` AFTER UPDATE ON `d`.`new` FOR EACH ROW SET @x = 1'
)
await db.query(
  id,
  'DROP TABLE edits, edits_nokey, dup_full, dup_struct, dup_part, dup_src, dup_parent'
)
db.closeSession(id)

if (certs) {
  // SSL without certificates
  let info = await db.testConnection({ ...base, ssl: { ...base.ssl, enabled: true } })
  assert.ok(info.sslCipher, 'expected an SSL cipher')
  // X509 user with CA verification + client cert/key (what SQLyog's SSL tab does)
  const ssl = {
    enabled: true,
    ca: join(certs, 'ca.pem'),
    cert: join(certs, 'client-cert.pem'),
    key: join(certs, 'client-key.pem'),
    cipher: '',
    verify: true
  }
  info = await db.testConnection({ ...base, user: 'ssluser', password: 'sslpw', ssl })
  assert.ok(info.sslCipher)
  // the X509 user is refused without a client certificate
  await assert.rejects(
    db.testConnection({
      ...base,
      user: 'ssluser',
      password: 'sslpw',
      ssl: { ...ssl, cert: '', key: '' }
    }),
    /Access denied/
  )
  // missing file is reported, not crashed on
  await assert.rejects(
    db.testConnection({ ...base, ssl: { ...ssl, ca: join(certs, 'nope.pem') } }),
    /ENOENT|no such file/
  )
  console.log('ssl cipher:', info.sslCipher)
}

// SSH tunnel: MYSQL_TEST_SSH=sshHost:sshPort:user:password:mysqlHostSeenFromSsh
if (process.env.MYSQL_TEST_SSH) {
  const [host, port, user, password, mysqlHost] = process.env.MYSQL_TEST_SSH.split(':')
  const ssh = { ...base.ssh, enabled: true, host, port: Number(port), user, password }
  const viaSsh = { ...base, host: mysqlHost, port: 3306, ssh }
  let info = await db.testConnection(viaSsh)
  assert.match(info.serverVersion, /^\d/)
  // SSL inside the SSH tunnel
  info = await db.testConnection({ ...viaSsh, ssl: { ...base.ssl, enabled: true } })
  assert.ok(info.sslCipher)
  await assert.rejects(
    db.testConnection({ ...viaSsh, ssh: { ...ssh, password: 'wrong' } }),
    /^Error: SSH: /
  )
  // a session through the tunnel can run and cancel queries
  const s = await db.openSession(viaSsh)
  const slow2 = db.query(s.sessionId, 'SELECT SLEEP(20)')
  await new Promise((res) => setTimeout(res, 500))
  await db.cancel(s.sessionId)
  await slow2
  db.closeSession(s.sessionId)
  console.log('ssh tunnel: ok')
}

console.log('db: all tests passed')
