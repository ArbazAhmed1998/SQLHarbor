// Import CSV, copy to another host/database, User Manager — against a real MySQL:
//   MYSQL_TEST_PORT=3307 MYSQL_TEST_PW=rootpw node --import ./scripts/ts-resolve.mjs src/main/phase4.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as db from './db'
import * as tools from './tools'
import { DEFAULT_CSV_READ } from '../shared/csv'
import { dbPattern, userSql } from '../shared/users'
import { DEFAULT_SSH, type ConnConfig, type ResultSet } from '../shared/types'

const cfg: ConnConfig = {
  id: 't',
  name: 't',
  color: '',
  host: '127.0.0.1',
  port: Number(process.env.MYSQL_TEST_PORT ?? 3306),
  user: 'root',
  password: process.env.MYSQL_TEST_PW ?? '',
  savePassword: false,
  database: 'testdb',
  compress: false,
  connectTimeout: 10,
  initCommands: '',
  ssl: { enabled: false, ca: '', cert: '', key: '', cipher: '', verify: false },
  ssh: DEFAULT_SSH
}
const id = (await db.openSession(cfg)).sessionId
const other = (await db.openSession(cfg)).sessionId // stands in for "another host"
const rows = async (s: string, sql: string): Promise<unknown[][]> =>
  ((await db.query(s, sql)).results[0] as ResultSet).rows
const tmp = mkdtempSync(join(tmpdir(), 'p4-'))

// ---- Import CSV ----
await db.query(id, 'DROP TABLE IF EXISTS csv_t')
await db.query(id, 'CREATE TABLE csv_t (id INT PRIMARY KEY, name VARCHAR(30), note TEXT)')
const csv = join(tmp, 'in.csv')
writeFileSync(csv, 'id,name,note\r\n1,"Ann, A.","multi\nline"\r\n2,Bob,\\N\r\n3,"O\'Neil",x\r\n')
const opts = {
  ...DEFAULT_CSV_READ,
  columns: ['id', 'name', 'note'],
  mode: 'insert' as const,
  bulk: 2
}
assert.equal(await tools.importCsv(id, 'testdb', 'csv_t', csv, opts, () => {}), 3)
assert.deepEqual(await rows(id, 'SELECT * FROM csv_t ORDER BY id'), [
  [1, 'Ann, A.', 'multi\nline'],
  [2, 'Bob', null],
  [3, "O'Neil", 'x']
])
// duplicates: plain INSERT fails and says where, IGNORE skips, REPLACE overwrites
await assert.rejects(
  tools.importCsv(id, 'testdb', 'csv_t', csv, opts, () => {}),
  /Row 1 of the data.*Duplicate.*0 row\(s\) before it/s
)
writeFileSync(csv, 'id,name\n1,Changed\n4,New\n')
await tools.importCsv(
  id,
  'testdb',
  'csv_t',
  csv,
  { ...opts, columns: ['id', 'name'], mode: 'ignore' },
  () => {}
)
assert.deepEqual(await rows(id, 'SELECT name FROM csv_t WHERE id IN (1, 4) ORDER BY id'), [
  ['Ann, A.'],
  ['New']
])
await tools.importCsv(
  id,
  'testdb',
  'csv_t',
  csv,
  { ...opts, columns: ['id', 'name'], mode: 'replace' },
  () => {}
)
assert.deepEqual(await rows(id, 'SELECT name, note FROM csv_t WHERE id = 1'), [['Changed', null]])

// a latin1 file with the right encoding option imports as the real characters
await db.query(id, 'TRUNCATE csv_t')
writeFileSync(csv, Buffer.from('id,name\n7,Caf\xe9 \xfcber\n', 'latin1'))
await tools.importCsv(
  id,
  'testdb',
  'csv_t',
  csv,
  { ...opts, columns: ['id', 'name'], encoding: 'windows-1252' },
  () => {}
)
assert.deepEqual(await rows(id, 'SELECT name FROM csv_t'), [['Café über']])
// the exact bad row is named, the good rows before it stay imported
writeFileSync(csv, 'id,name\n8,ok\n9,ok\n8,dup\n10,never\n')
await assert.rejects(
  tools.importCsv(
    id,
    'testdb',
    'csv_t',
    csv,
    { ...opts, columns: ['id', 'name'], bulk: 10 },
    () => {}
  ),
  /Row 3 of the data.*Duplicate.*2 row\(s\) before it/s
)
assert.deepEqual(await rows(id, 'SELECT id FROM csv_t WHERE id >= 8 ORDER BY id'), [[8], [9]])

// back to four rows for the copy test below
await db.query(id, 'TRUNCATE csv_t')
await db.query(id, "INSERT INTO csv_t (id, name) VALUES (1, 'a'), (2, 'b'), (3, 'c'), (4, 'd')")

// ---- Copy database to another connection ----
await db.query(other, 'USE testdb')
await db.query(id, 'DROP DATABASE IF EXISTS copy_target')
await db.query(id, 'DROP VIEW IF EXISTS v_csv')
await db.query(id, 'CREATE VIEW v_csv AS SELECT id FROM csv_t')
const res = await tools.copyDatabase(
  id,
  'testdb',
  other,
  'copy_target',
  {
    tables: ['csv_t', 'people'],
    views: true,
    procedures: false,
    functions: false,
    triggers: true,
    events: false,
    structure: true,
    data: true,
    createDb: false,
    useDb: false,
    drop: true,
    bulk: 100
  },
  () => {}
)
assert.deepEqual(res.errors, [])
assert.deepEqual(await rows(other, 'SELECT COUNT(*) FROM copy_target.csv_t'), [['4']])
assert.deepEqual(await rows(other, 'SELECT COUNT(*) FROM copy_target.v_csv'), [['4']])
assert.equal(db.session(other).cfg.database, 'testdb', 'target session is back on its database')
await db.query(id, 'DROP DATABASE copy_target')
await db.query(id, 'DROP VIEW v_csv')
await db.query(id, 'DROP TABLE csv_t')

// ---- User Manager ----
await db.query(id, "DROP USER IF EXISTS 'um_test'@'%', 'um_test'@'localhost'")
for (const s of userSql(null, {
  user: 'um_test',
  host: '%',
  password: 'Secret#1',
  global: ['PROCESS'],
  dbs: { [dbPattern('test_db')]: ['SELECT', 'INSERT'] }
}))
  await db.query(id, s)
assert.ok((await tools.listUsers(id)).some((u) => u.user === 'um_test' && u.host === '%'))
const def = await tools.userDef(id, 'um_test', '%')
assert.deepEqual(def.global, ['PROCESS'])
assert.deepEqual(def.dbs, { 'test\\_db': ['SELECT', 'INSERT'] })
for (const s of userSql(def, {
  ...def,
  host: 'localhost',
  global: [],
  dbs: { 'test\\_db': ['SELECT'] }
}))
  await db.query(id, s)
const def2 = await tools.userDef(id, 'um_test', 'localhost')
assert.deepEqual([def2.global, def2.dbs], [[], { 'test\\_db': ['SELECT'] }])
await db.query(id, "DROP USER 'um_test'@'localhost'")

db.closeSession(id)
db.closeSession(other)
console.log('phase4: all tests passed')
