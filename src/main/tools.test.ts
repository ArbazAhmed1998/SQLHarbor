// Integration self-check of the Phase 3/4 tools against a real MySQL. Run with:
//   MYSQL_TEST_PORT=3307 MYSQL_TEST_PW=rootpw node --import ./scripts/ts-resolve.mjs src/main/tools.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import * as db from './db'
import * as tools from './tools'
import {
  alterTableSql,
  binaryCollation,
  createTableSql,
  emptyColumn,
  isBinaryColumn,
  type TableDef
} from '../shared/ddl'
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
  database: '',
  compress: false,
  connectTimeout: 10,
  initCommands: '',
  ssl: { enabled: false, ca: '', cert: '', key: '', cipher: '', verify: false },
  ssh: DEFAULT_SSH
}
const id = (await db.openSession(cfg)).sessionId
const rows = async (sql: string): Promise<unknown[][]> =>
  ((await db.query(id, sql)).results[0] as ResultSet).rows
const tmp = mkdtempSync(join(tmpdir(), 'sqlharbor-'))
await db.query(id, 'CREATE DATABASE IF NOT EXISTS testdb')
await db.query(id, 'USE testdb')

// ---- table designer: create, load, no-op, alter, reload ----
await db.query(id, 'DROP TABLE IF EXISTS des_t, des_child')
await db.query(
  id,
  createTableSql({
    db: 'testdb',
    name: 'des_t',
    columns: [
      {
        ...emptyColumn(),
        name: 'id',
        type: 'int',
        length: '',
        unsigned: true,
        notNull: true,
        autoIncrement: true
      },
      {
        ...emptyColumn(),
        name: 'code',
        type: 'char',
        length: '3',
        notNull: true,
        default: 'abc',
        comment: "it's"
      },
      { ...emptyColumn(), name: 'price', type: 'decimal', length: '10,2', default: '0.00' },
      {
        ...emptyColumn(),
        name: 'ts',
        type: 'timestamp',
        length: '',
        default: 'CURRENT_TIMESTAMP',
        onUpdate: 'CURRENT_TIMESTAMP'
      },
      { ...emptyColumn(), name: 'kind', type: 'enum', length: "'a','b'", default: 'a' },
      {
        ...emptyColumn(),
        name: 'double_price',
        type: 'decimal',
        length: '11,2',
        generated: 'price * 2',
        stored: true
      }
    ],
    indexes: [
      { origName: '', name: '', kind: 'PRIMARY', columns: ['id'], comment: '' },
      { origName: '', name: 'uq_code', kind: 'UNIQUE', columns: ['code'], comment: '' }
    ],
    foreignKeys: [],
    options: {
      engine: 'InnoDB',
      charset: 'utf8mb4',
      collation: '',
      comment: 'designer test',
      autoIncrement: '',
      rowFormat: ''
    }
  })
)
const def = await tools.tableDef(id, 'testdb', 'des_t')
assert.deepEqual(
  alterTableSql(def, structuredClone(def)),
  [],
  'loading then saving unchanged is a no-op'
)
// MariaDB and MySQL 5.7 keep the display width of integer types (int(11)); MySQL 8 does not
const widths = /mariadb|^5\./i.test(String((await rows('SELECT VERSION()'))[0][0]))
assert.deepEqual(
  def.columns.map((c) => [
    c.name,
    c.type,
    widths && /^(tiny|small|medium|big)?int$/.test(c.type) ? '' : c.length,
    c.default
  ]),
  [
    ['id', 'int', '', ''],
    ['code', 'char', '3', 'abc'],
    ['price', 'decimal', '10,2', '0.00'],
    ['ts', 'timestamp', '', 'CURRENT_TIMESTAMP'],
    ['kind', 'enum', "'a','b'", 'a'],
    ['double_price', 'decimal', '11,2', '']
  ]
)
assert.equal(def.columns[3].onUpdate, 'CURRENT_TIMESTAMP')
assert.match(def.columns[5].generated, /price/)
assert.equal(def.options.comment, 'designer test')

await db.query(id, 'CREATE TABLE des_child (pid INT UNSIGNED PRIMARY KEY)')
const ed = structuredClone(def)
ed.columns[1] = { ...ed.columns[1], name: 'code2', length: '5' } // rename + retype
const [idCol, code, price, , kind, dbl] = ed.columns
ed.columns = [
  kind,
  idCol,
  code,
  price,
  dbl,
  { ...emptyColumn(), name: 'note', type: 'text', length: '' }
] // move, drop ts, add
ed.indexes.push({ origName: '', name: 'ix_kind', kind: 'INDEX', columns: ['kind'], comment: '' })
ed.foreignKeys.push({
  origName: '',
  name: 'fk_des',
  columns: ['id'],
  refDb: 'testdb',
  refTable: 'des_child',
  refColumns: ['pid'],
  onDelete: 'CASCADE',
  onUpdate: ''
})
ed.options.comment = 'changed'
for (const stmt of alterTableSql(def, ed)) await db.query(id, stmt)
const def2 = await tools.tableDef(id, 'testdb', 'des_t')
assert.deepEqual(
  def2.columns.map((c) => c.name),
  ['kind', 'id', 'code2', 'price', 'double_price', 'note']
)
assert.equal(def2.columns[2].length, '5')
assert.ok(def2.indexes.some((i) => i.name === 'ix_kind'))
assert.equal(def2.foreignKeys[0]?.onDelete, 'CASCADE')
assert.equal(def2.options.comment, 'changed')
assert.deepEqual(alterTableSql(def2, structuredClone(def2)), [])
assert.match(await tools.objectDdl(id, 'table', 'testdb', 'des_t'), /CREATE TABLE `des_t`/)
assert.ok((await tools.serverLists(id)).engines.includes('InnoDB'))

// the designer's Binary flag: a _bin collation, written, read back and cleared again
await db.query(id, 'DROP TABLE IF EXISTS bin_t')
await db.query(id, 'CREATE TABLE bin_t (id INT PRIMARY KEY, n VARCHAR(20), num INT)')
await db.query(id, "INSERT INTO bin_t VALUES (1, 'abc', 1), (2, 'ABC', 2)")
const countAbc = async (): Promise<number> =>
  Number((await rows("SELECT COUNT(*) FROM bin_t WHERE n = 'ABC'"))[0][0])
assert.equal(await countAbc(), 2, 'a case-insensitive column matches both')
const binLists = await tools.serverLists(id)
const setBinary = async (on: boolean): Promise<TableDef> => {
  const before = await tools.tableDef(id, 'testdb', 'bin_t')
  const after = structuredClone(before)
  after.columns[1].collation = binaryCollation(after.columns[1], after.options, binLists, on)
  for (const stmt of alterTableSql(before, after)) await db.query(id, stmt)
  return tools.tableDef(id, 'testdb', 'bin_t')
}
let bin = await tools.tableDef(id, 'testdb', 'bin_t')
assert.ok(!isBinaryColumn(bin.columns[1], bin.options))
assert.ok(!isBinaryColumn(bin.columns[2], bin.options), 'an INT is never binary')
bin = await setBinary(true)
assert.ok(isBinaryColumn(bin.columns[1], bin.options), 'read back as binary: ' + bin.columns[1].collation)
assert.equal(await countAbc(), 1, 'a binary column is case sensitive')
bin = await setBinary(false)
assert.ok(!isBinaryColumn(bin.columns[1], bin.options))
assert.equal(bin.columns[1].collation, '', 'cleared: it inherits the table again')
assert.equal(await countAbc(), 2)
await db.query(id, 'DROP TABLE bin_t')

// ---- export: every row streamed to a file ----
await db.query(id, 'DROP TABLE IF EXISTS exp_t')
await db.query(id, 'CREATE TABLE exp_t (id INT PRIMARY KEY, name VARCHAR(20), b VARBINARY(4))')
await db.query(id, `INSERT INTO exp_t VALUES (1, 'a,"b', x'0aff'), (2, NULL, NULL)`)
const csvFile = join(tmp, 'e.csv')
const select = 'SELECT * FROM testdb.exp_t ORDER BY id'
assert.equal(await tools.exportQuery(id, select, DEFAULT_EXPORT, csvFile, () => {}), 2)
assert.equal(readFileSync(csvFile, 'utf8'), '"id","name","b"\r\n"1","a,""b","0x0AFF"\r\n"2",,\r\n')
const sqlFile = join(tmp, 'e.sql')
await tools.exportQuery(
  id,
  select,
  { ...DEFAULT_EXPORT, format: 'sql', sql: { table: 'exp_t', bulk: 1 } },
  sqlFile,
  () => {}
)
assert.equal(
  readFileSync(sqlFile, 'utf8'),
  "INSERT INTO `exp_t` (`id`, `name`, `b`) VALUES (1, 'a,\\\"b', X'0aff');\n" +
    'INSERT INTO `exp_t` (`id`, `name`, `b`) VALUES (2, NULL, NULL);\n'
)
await assert.rejects(
  tools.exportQuery(id, 'SELEC 1', DEFAULT_EXPORT, join(tmp, 'x.csv'), () => {}),
  /Error Code: 1064/
)

// .xlsx: a real zip whose cells keep the column types; fixed-length text sizes columns from the table
await db.query(id, 'DROP TABLE IF EXISTS exp_x')
await db.query(
  id,
  'CREATE TABLE exp_x (id INT PRIMARY KEY, n VARCHAR(8), born DATE, seen DATETIME, price DECIMAL(10,2), big BIGINT)'
)
await db.query(
  id,
  `INSERT INTO exp_x VALUES (1, 'ab', '2024-03-05', '2024-03-05 12:00:00', 19.99, 12345678901234567), (2, NULL, NULL, NULL, NULL, NULL)`
)
const xlsxFile = join(tmp, 'e.xlsx')
const xsel = 'SELECT * FROM testdb.exp_x ORDER BY id'
assert.equal(
  await tools.exportQuery(id, xsel, { ...DEFAULT_EXPORT, format: 'excel', sql: { table: 'exp_x', bulk: 1 } }, xlsxFile, () => {}),
  2
)
const xzip = unzipSync(new Uint8Array(readFileSync(xlsxFile)))
const xsheet = strFromU8(xzip['xl/worksheets/sheet1.xml'])
assert.match(strFromU8(xzip['xl/workbook.xml']), /<sheet name="exp_x"/)
assert.match(xsheet, /<c r="A2"><v>1<\/v><\/c>/, 'INT is a number')
assert.match(xsheet, /<c r="C2" s="2"><v>45356<\/v><\/c>/, 'DATE is a date')
assert.match(xsheet, /<c r="D2" s="3"><v>45356\.5<\/v><\/c>/, 'DATETIME is a date and time')
assert.match(xsheet, /<c r="E2"><v>19\.99<\/v><\/c>/, 'DECIMAL is a number')
assert.match(xsheet, /<c r="F2" t="inlineStr"><is><t xml:space="preserve">12345678901234567<\/t>/, 'a 17-digit BIGINT stays exact text')
assert.ok(!xsheet.includes('r="B3"'), 'NULL leaves the cell out')
const fixedFile = join(tmp, 'e.txt')
await tools.exportQuery(
  id,
  xsel,
  { ...DEFAULT_EXPORT, format: 'fixed', csv: { ...DEFAULT_EXPORT.csv, lineEnd: '\n' } },
  fixedFile,
  () => {}
)
const fixedLines = readFileSync(fixedFile, 'utf8').split('\n')
assert.equal(fixedLines.length, 4)
assert.ok(fixedLines[1].startsWith('1  ') && fixedLines[1].includes('ab'), 'rows line up under their columns')
assert.equal(new Set(fixedLines.slice(0, 3).map((l) => l.length)).size, 1, 'every line is the same width')

// a folder that does not exist is a normal error, not a crash of the main process
const missing = join(tmp, 'no-such-folder', 'x.csv')
await assert.rejects(
  tools.exportQuery(id, select, DEFAULT_EXPORT, missing, () => {}),
  /Cannot write to .*the folder does not exist/
)
await assert.rejects(
  tools.schemaHtml(id, 'testdb', missing),
  /Cannot write to .*the folder does not exist/
)

// ---- Backup As SQL Dump -> Execute SQL Script into another database -> same contents ----
await db.query(id, 'DROP VIEW IF EXISTS v_exp2, v_exp')
await db.query(id, 'CREATE VIEW v_exp2 AS SELECT 1 AS one') // replaced below: created before v_exp alphabetically
await db.query(id, 'CREATE VIEW v_exp AS SELECT id, name FROM exp_t')
await db.query(id, 'CREATE OR REPLACE VIEW v_exp2 AS SELECT id FROM v_exp') // depends on v_exp
await db.query(id, 'DROP TRIGGER IF EXISTS trg_exp')
await db.query(
  id,
  "CREATE TRIGGER trg_exp BEFORE INSERT ON exp_t FOR EACH ROW SET NEW.name = COALESCE(NEW.name, 'dflt')"
)
await db.query(id, 'DROP PROCEDURE IF EXISTS p_dump')
await db.query(id, 'CREATE PROCEDURE p_dump() BEGIN SELECT 1; SELECT 2; END')
const dumpFile = join(tmp, 'dump.sql')
await tools.dumpDatabase(
  id,
  'testdb',
  {
    tables: ['des_child', 'des_t', 'exp_t'],
    views: true,
    procedures: true,
    functions: true,
    triggers: true,
    events: true,
    structure: true,
    data: true,
    createDb: false,
    useDb: false,
    drop: true,
    bulk: 1
  },
  dumpFile,
  () => {}
)
await db.query(id, 'DROP DATABASE IF EXISTS restore_t')
await db.query(id, 'CREATE DATABASE restore_t')
await db.query(id, 'USE restore_t')
const script = await tools.runScript(id, dumpFile, true, () => {})
assert.deepEqual(script.errors, [])
assert.ok(script.executed > 10)
for (const t of ['exp_t', 'des_t'])
  assert.equal(await db.tableCount(id, 'restore_t', t), await db.tableCount(id, 'testdb', t), t)
assert.equal((await rows('SELECT * FROM restore_t.v_exp2')).length, 2)
assert.deepEqual((await rows('SELECT b FROM restore_t.exp_t WHERE id = 1'))[0], ['0x0AFF'])
const restored = await db.objects(id, 'restore_t')
assert.ok(restored.triggers.includes('trg_exp'))
assert.ok(restored.procedures.includes('p_dump'))
// compare as if both lived in database "x" (foreign keys point at their own database)
const asX = async (d: string): Promise<TableDef> => {
  const t = await tools.tableDef(id, d, 'des_t')
  return {
    ...t,
    db: 'x',
    foreignKeys: t.foreignKeys.map((f) => ({ ...f, refDb: f.refDb === d ? 'x' : f.refDb }))
  }
}
assert.deepEqual(
  alterTableSql(await asX('testdb'), await asX('restore_t')).filter(
    (s) => !/AUTO_INCREMENT=/.test(s)
  ),
  [],
  'restored table definition matches'
)
await db.query(id, 'DROP DATABASE restore_t')
await db.query(id, 'USE testdb')

// ---- Create Schema For Database In HTML ----
const htmlFile = join(tmp, 's.html')
await tools.schemaHtml(id, 'testdb', htmlFile)
assert.match(readFileSync(htmlFile, 'utf8'), /<h2 id="exp_t">exp_t<\/h2>/)

await db.query(id, 'DROP VIEW v_exp2, v_exp')
await db.query(id, 'DROP PROCEDURE p_dump')
await db.query(id, 'DROP TABLE exp_t, des_t, des_child')
db.closeSession(id)
console.log('tools: all tests passed')
