// Regression tests for bugs found by QA. Run with:
//   MYSQL_TEST_PORT=3307 MYSQL_TEST_PW=rootpw node --import ./scripts/ts-resolve.mjs src/main/qafixes.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as db from './db'
import * as tools from './tools'
import { DEFAULT_CSV_READ } from '../shared/csv'
import { DEFAULT_EXPORT } from '../shared/exportFormat'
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
const tmp = mkdtempSync(join(tmpdir(), 'qa-'))
const dump = {
  views: false,
  procedures: true,
  functions: true,
  triggers: false,
  events: false,
  structure: true,
  data: true,
  createDb: false,
  useDb: false,
  drop: true,
  bulk: 10
}

// a statement over max_allowed_packet fails at once instead of hanging the session
const limit = Number((await rows('SELECT @@max_allowed_packet'))[0][0])
const huge = `SELECT LENGTH('${'x'.repeat(limit + 10)}')`
await assert.rejects(db.query(id, huge), /Error Code: 1153/)
assert.deepEqual((await rows('SELECT 1')).map((r) => r.map(String)), [['1']], 'session still works') // MariaDB sends a small literal as a number

// Export As SQL leaves generated columns out; XML declares its xsi namespace
await db.query(id, 'DROP TABLE IF EXISTS qa_gen')
await db.query(
  id,
  'CREATE TABLE qa_gen (a INT, b INT GENERATED ALWAYS AS (a * 2) STORED, c INT GENERATED ALWAYS AS (a + 1) VIRTUAL, d INT)'
)
await db.query(id, 'INSERT INTO qa_gen (a, d) VALUES (1, 10), (2, NULL)')
const sqlFile = join(tmp, 'g.sql')
await tools.exportQuery(
  id,
  'SELECT * FROM testdb.qa_gen ORDER BY a',
  { ...DEFAULT_EXPORT, format: 'sql', sql: { table: 'qa_gen', bulk: 1 } },
  sqlFile,
  () => {}
)
assert.equal(
  readFileSync(sqlFile, 'utf8'),
  'INSERT INTO `qa_gen` (`a`, `d`) VALUES (1, 10);\nINSERT INTO `qa_gen` (`a`, `d`) VALUES (2, NULL);\n'
)
const xmlFile = join(tmp, 'g.xml')
await tools.exportQuery(
  id,
  'SELECT a FROM qa_gen',
  { ...DEFAULT_EXPORT, format: 'xml' },
  xmlFile,
  () => {}
)
assert.match(
  readFileSync(xmlFile, 'utf8'),
  /<data xmlns:xsi="http:\/\/www\.w3\.org\/2001\/XMLSchema-instance">/
)
await db.query(id, 'DROP TABLE qa_gen')

// JSON numbers beyond 2^53 survive a dump and restore as numbers
await db.query(id, 'DROP TABLE IF EXISTS qa_json')
await db.query(id, 'CREATE TABLE qa_json (j JSON)')
await db.query(
  id,
  'INSERT INTO qa_json VALUES (\'12345678901234567890\'), (\'{"a": 1.50, "b": [1, 2]}\')'
)
const before = await rows('SELECT JSON_TYPE(j), CAST(j AS CHAR) FROM qa_json')
const grid = (await rows('SELECT j FROM qa_json'))[0][0]
assert.equal(grid, '12345678901234567890', 'the grid shows the stored JSON text')
// routines are restored under the sql_mode they were created with
await db.query(id, 'DROP PROCEDURE IF EXISTS qa_proc')
await db.query(id, "SET SESSION sql_mode = CONCAT(@@sql_mode, ',ANSI_QUOTES')")
await db.query(id, 'CREATE PROCEDURE qa_proc() BEGIN SELECT 1; END')
await db.query(id, 'SET SESSION sql_mode = DEFAULT')
const normalMode = String((await rows('SELECT @@SESSION.sql_mode'))[0][0])
const file = join(tmp, 'd.sql')
await tools.dumpDatabase(id, 'testdb', { ...dump, tables: ['qa_json'] }, file, () => {})
await db.query(id, 'DROP DATABASE IF EXISTS qa_restore2')
await db.query(id, 'CREATE DATABASE qa_restore2')
await db.query(id, 'USE qa_restore2')
const res = await tools.runScript(id, file, true, () => {})
assert.deepEqual(res.errors, [])
assert.deepEqual(
  await rows('SELECT JSON_TYPE(j), CAST(j AS CHAR) FROM qa_restore2.qa_json'),
  before
)
assert.equal(
  String((await rows('SELECT @@SESSION.sql_mode'))[0][0]),
  normalMode,
  'script leaves the mode as it was'
)
const [proc] = await rows('SHOW CREATE PROCEDURE qa_restore2.qa_proc').then(() =>
  rows(
    "SELECT SQL_MODE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = 'qa_restore2' AND ROUTINE_NAME = 'qa_proc'"
  )
)
assert.match(String(proc[0]), /ANSI_QUOTES/)
await db.query(id, 'DROP DATABASE qa_restore2')
await db.query(id, 'USE testdb')
await db.query(id, 'DROP PROCEDURE qa_proc')
await db.query(id, 'DROP TABLE qa_json')

// grid saves on a connection with NO_BACKSLASH_ESCAPES keep quotes and backslashes intact
const nb = (
  await db.openSession({
    ...cfg,
    initCommands: "SET SESSION sql_mode = CONCAT(@@sql_mode, ',NO_BACKSLASH_ESCAPES')"
  })
).sessionId
await db.query(nb, 'DROP TABLE IF EXISTS qa_nb')
await db.query(nb, 'CREATE TABLE qa_nb (id INT PRIMARY KEY AUTO_INCREMENT, s VARCHAR(40))')
const saved = await db.applyChanges(nb, 'testdb', 'qa_nb', [
  { type: 'insert', values: { s: "O'Brien C:\\temp" } }
])
assert.equal(saved.error, '')
assert.deepEqual(await rows('SELECT s FROM qa_nb', id), [["O'Brien C:\\temp"]])
const upd = await db.applyChanges(nb, 'testdb', 'qa_nb', [
  {
    type: 'update',
    key: { where: { id: 1, s: "O'Brien C:\\temp" }, limit1: false },
    set: { s: "it's \\n" }
  }
])
assert.equal(upd.error, '')
assert.deepEqual(await rows('SELECT s FROM qa_nb', id), [["it's \\n"]])
await db.query(nb, 'DROP TABLE qa_nb')
db.closeSession(nb)

// an aborted script puts the session's sql_mode and key checks back
import { writeFileSync } from 'node:fs'
const leak = join(tmp, 'leak.sql')
writeFileSync(
  leak,
  "SET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\nSET FOREIGN_KEY_CHECKS=0;\nSELECT 1;\nINSERT INTO nosuch_table VALUES (1);\nSELECT 2;\n"
)
const modeBefore = await rows('SELECT @@SESSION.sql_mode, @@SESSION.foreign_key_checks')
const aborted = await tools.runScript(id, leak, true, () => {})
assert.equal(aborted.errors.length, 1)
assert.deepEqual(await rows('SELECT @@SESSION.sql_mode, @@SESSION.foreign_key_checks'), modeBefore)

// sessions do not start with IGNORE_SPACE (it breaks `CREATE TABLE count (...)`)
assert.ok(!String((await rows('SELECT @@SESSION.sql_mode'))[0][0]).includes('IGNORE_SPACE'))
await db.query(id, 'DROP TABLE IF EXISTS count')
await db.query(id, 'CREATE TABLE count (i INT)')
await db.query(id, 'DROP TABLE count')

// a CSV that is not UTF-8 is read as Windows-1252 without choosing an encoding
await db.query(id, 'DROP TABLE IF EXISTS qa_enc')
await db.query(id, 'CREATE TABLE qa_enc (id INT, name VARCHAR(30))')
const latin = join(tmp, 'latin.csv')
writeFileSync(latin, Buffer.from('id,name\n1,Caf\xe9\n', 'latin1'))
await tools.importCsv(
  id,
  'testdb',
  'qa_enc',
  latin,
  { ...DEFAULT_CSV_READ, columns: ['id', 'name'], mode: 'insert', bulk: 10 },
  () => {}
)
assert.deepEqual(await rows('SELECT name FROM qa_enc'), [['Café']])
await db.query(id, 'DROP TABLE qa_enc')

// table designer: advanced table properties, index structure and the varchar length check round-trip
import { alterTableSql, createTableSql, emptyColumn } from '../shared/ddl'
await db.query(id, 'DROP TABLE IF EXISTS qa_adv')
const advDef = {
  db: 'testdb',
  name: 'qa_adv',
  columns: [
    { ...emptyColumn(), name: 'id', type: 'int', length: '', notNull: true },
    { ...emptyColumn(), name: 'v', type: 'varchar', length: '20' }
  ],
  indexes: [
    {
      origName: '',
      name: '',
      kind: 'PRIMARY' as const,
      columns: ['id'],
      comment: '',
      method: 'BTREE'
    },
    {
      origName: '',
      name: 'ix_v',
      kind: 'INDEX' as const,
      columns: ['v'],
      comment: '',
      method: 'BTREE'
    }
  ],
  foreignKeys: [],
  options: {
    engine: 'InnoDB',
    charset: 'utf8mb4',
    collation: '',
    comment: '',
    autoIncrement: '',
    rowFormat: '',
    checksum: '1',
    delayKeyWrite: '',
    avgRowLength: '100',
    maxRows: '5000',
    minRows: '10'
  }
}
await db.query(id, createTableSql(advDef))
const loaded = await tools.tableDef(id, 'testdb', 'qa_adv')
assert.deepEqual(
  [
    loaded.options.checksum,
    loaded.options.maxRows,
    loaded.options.minRows,
    loaded.options.avgRowLength
  ],
  ['1', '5000', '10', '100']
)
assert.deepEqual(
  loaded.indexes.map((i) => i.method),
  ['BTREE', 'BTREE']
)
assert.deepEqual(
  alterTableSql(loaded, structuredClone(loaded)),
  [],
  'loading then saving is a no-op'
)
const changed = structuredClone(loaded)
changed.options.checksum = ''
changed.options.maxRows = '9000'
for (const stmt of alterTableSql(loaded, changed)) await db.query(id, stmt)
const reloaded = await tools.tableDef(id, 'testdb', 'qa_adv')
assert.deepEqual([reloaded.options.checksum, reloaded.options.maxRows], ['', '9000'])
await db.query(id, 'DROP TABLE qa_adv')
assert.throws(
  () =>
    createTableSql({
      ...advDef,
      columns: [{ ...emptyColumn(), name: 'v', type: 'varchar', length: '' }]
    }),
  /Length must be specified for varchar/
)
assert.match(
  createTableSql({ ...advDef, indexes: [{ ...advDef.indexes[1], method: 'HASH' }] }),
  /KEY `ix_v` USING HASH \(`v`\)/
)

db.closeSession(id)
console.log('qafixes: all tests passed')
