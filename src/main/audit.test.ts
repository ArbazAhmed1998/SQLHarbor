// Tests for the features added after the SQLyog gap audit. Run with:
//   MYSQL_TEST_PORT=3307 MYSQL_TEST_PW=rootpw node --import ./scripts/ts-resolve.mjs src/main/audit.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as db from './db'
import * as tools from './tools'
import { createTableSql, emptyColumn } from '../shared/ddl'
import { DEFAULT_EXPORT, exportText } from '../shared/exportFormat'
import { userSql } from '../shared/users'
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
const rows = async (sql: string, s = id): Promise<unknown[][]> =>
  ((await db.query(s, sql)).results[0] as ResultSet).rows
const tmp = mkdtempSync(join(tmpdir(), 'audit-'))
const dump = {
  views: false,
  procedures: false,
  functions: false,
  triggers: false,
  events: false,
  structure: true,
  data: true,
  createDb: false,
  useDb: false,
  drop: true,
  bulk: 10
}

// backup consistency options leave the user's connection exactly as it was
await db.query(id, 'DROP TABLE IF EXISTS qa_bk')
await db.query(id, 'CREATE TABLE qa_bk (id INT PRIMARY KEY, v VARCHAR(10))')
await db.query(id, "INSERT INTO qa_bk VALUES (3, 'c'), (1, 'a'), (2, 'b')")
// the variable is tx_isolation on MariaDB before 11.1
const isolationNow = async (): Promise<string> =>
  String(
    (await rows('SELECT @@SESSION.transaction_isolation').catch(() => rows('SELECT @@SESSION.tx_isolation')))[0][0]
  )
const isolation = await isolationNow()
for (const opt of [
  { singleTransaction: true },
  { lockTables: true },
  { flushLogs: true, singleTransaction: true }
]) {
  const f = join(tmp, 'bk-' + Object.keys(opt).join('-') + '.sql')
  await tools.dumpDatabase(id, 'testdb', { ...dump, ...opt, tables: ['qa_bk'] }, f, () => {})
  assert.match(readFileSync(f, 'utf8'), /INSERT INTO `qa_bk`/)
  assert.equal(await isolationNow(), isolation)
  // would fail while the tables were still locked / a transaction were still open
  await db.query(id, "INSERT INTO qa_bk VALUES (100, 'x')")
  await db.query(id, 'DELETE FROM qa_bk WHERE id = 100')
}

// Table Data sorts the whole table on the server
const sorted = await db.tableData(id, 'testdb', 'qa_bk', 0, 2, '', { col: 'id', dir: 'DESC' })
assert.deepEqual(
  (sorted.results[0] as ResultSet).rows.map((r) => r[0]),
  [3, 2]
)
await db.query(id, 'DROP TABLE qa_bk')

// a duplicate column name is reported before MySQL sees it
assert.throws(
  () =>
    createTableSql({
      db: 'testdb',
      name: 'x',
      columns: [
        { ...emptyColumn(), name: 'a', type: 'int', length: '' },
        { ...emptyColumn(), name: 'A', type: 'int', length: '' }
      ],
      indexes: [],
      foreignKeys: [],
      options: {
        engine: '',
        charset: '',
        collation: '',
        comment: '',
        autoIncrement: '',
        rowFormat: ''
      }
    }),
  /Duplicate column name/
)

// user resource limits
await db.query(id, "DROP USER IF EXISTS 'qa_lim'@'%'")
const base = { user: 'qa_lim', host: '%', password: 'Pw#12345', global: [], dbs: {} }
for (const s of userSql(null, base)) await db.query(id, s)
const limited = {
  ...base,
  password: '',
  limits: { queries: '500', updates: '100', connections: '0', userConnections: '3' }
}
for (const s of userSql({ ...base, password: '' }, limited)) await db.query(id, s)
assert.deepEqual((await tools.userDef(id, 'qa_lim', '%')).limits, limited.limits)
await db.query(id, "DROP USER 'qa_lim'@'%'")

// CSV: enclose only when needed
const optional = { ...DEFAULT_EXPORT, csv: { ...DEFAULT_EXPORT.csv, optionally: true } }
assert.equal(
  exportText(
    ['a', 'b'],
    [
      ['plain', 'has,comma'],
      [7, 'say "hi"']
    ],
    optional
  ),
  'a,b\r\nplain,"has,comma"\r\n7,"say ""hi"""\r\n'
)

// a connection can start every session with its own SQL mode
const strict = (await db.openSession({ ...cfg, sqlMode: 'STRICT_ALL_TABLES' })).sessionId
assert.equal(String((await rows('SELECT @@SESSION.sql_mode', strict))[0][0]), 'STRICT_ALL_TABLES')
db.closeSession(strict)

// Export As: pick the fields, and write the table structure first
await db.query(id, 'DROP TABLE IF EXISTS qa_exp')
await db.query(id, 'CREATE TABLE qa_exp (id INT PRIMARY KEY, name VARCHAR(10), secret VARCHAR(10))')
await db.query(id, "INSERT INTO qa_exp VALUES (1, 'a', 's1'), (2, 'b', 's2')")
const described = await tools.describeQuery(id, 'SELECT * FROM testdb.qa_exp')
assert.deepEqual(described.columns, ['id', 'name', 'secret'])
assert.deepEqual(described.table, { db: 'testdb', name: 'qa_exp' })
const picked = join(tmp, 'picked.sql')
await tools.exportQuery(
  id,
  'SELECT * FROM testdb.qa_exp ORDER BY id',
  {
    ...DEFAULT_EXPORT,
    fields: ['id', 'name'],
    format: 'sql',
    sql: { table: 'qa_copy', bulk: 1, structure: true }
  },
  picked,
  () => {}
)
const pickedText = readFileSync(picked, 'utf8')
assert.match(pickedText, /DROP TABLE IF EXISTS `qa_copy`;\nCREATE TABLE `qa_copy` \(/)
assert.match(pickedText, /INSERT INTO `qa_copy` \(`id`, `name`\) VALUES \(1, 'a'\);/)
assert.ok(
  !pickedText.includes('secret') || pickedText.indexOf('secret') < pickedText.indexOf('INSERT')
)
assert.ok(!/INSERT[^\n]*secret/.test(pickedText))
await db.query(id, 'DROP TABLE qa_exp')

db.closeSession(id)
console.log('audit: all tests passed')
