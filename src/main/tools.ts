// Phase 3/4 server-side tools: table definitions for the designer, object DDL, streamed export,
// SQL dump (Backup Database), Execute SQL Script and the HTML schema report.
import mysql from 'mysql2/promise'
import type { FieldPacket } from 'mysql2/promise'
import { createReadStream, createWriteStream } from 'fs'
import type { Writable } from 'node:stream'
import { open, stat, unlink } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import type { Cell } from '../shared/types'
import {
  defaultText,
  mariaDefaultText,
  parseColumnType,
  type ForeignKeyDef,
  type IndexDef,
  type TableDef
} from '../shared/ddl'
import {
  sqlLiteral,
  writer,
  type ColumnMeta,
  type ExportOptions,
  type ExportValue,
  type Writer
} from '../shared/exportFormat'
import { XlsxFile } from './xlsx'
import { splitChunk } from '../shared/sqlsplit'
import * as ch from './clickhouse'
import { insertSql, parseCsvChunk, type CsvReadOptions } from '../shared/csv'
import { DB_PRIVS, GLOBAL_PRIVS, PRIV_COLUMNS, type UserDef } from '../shared/users'
import { column, mysqlError, query, run, session } from './db'

const q = mysql.escapeId
type Row = Record<string, string | number | null>
export type Progress = (text: string) => void

async function objects(id: string, sql: string, values: unknown[] = []): Promise<Row[]> {
  const [rows] = await run(id, mysql.format(sql, values as string[]), false)
  return rows as Row[]
}

// ---------- table designer ----------

export async function tableDef(id: string, db: string, table: string): Promise<TableDef> {
  const [t] = await objects(
    id,
    `SELECT t.ENGINE, t.TABLE_COLLATION, t.TABLE_COMMENT, t.AUTO_INCREMENT, t.ROW_FORMAT, t.CREATE_OPTIONS, COALESCE(c.CHARACTER_SET_NAME, SUBSTRING_INDEX(t.TABLE_COLLATION, '_', 1)) AS CHARSET
       FROM information_schema.TABLES t LEFT JOIN information_schema.COLLATIONS c ON c.COLLATION_NAME = t.TABLE_COLLATION
      WHERE t.TABLE_SCHEMA = ? AND t.TABLE_NAME = ?`,
    [db, table]
  )
  if (!t) throw new Error(`Table ${db}.${table} not found.`)
  const version = (await column(id, 'SELECT VERSION()'))[0] ?? ''
  const maria = /mariadb/i.test(version)
  // MySQL before 8.0.13 has no DEFAULT_GENERATED: CURRENT_TIMESTAMP comes as plain text
  const [major = 0, minor = 0, patch = 0] = (/^(\d+)\.(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number)
  const legacy = !maria && (major < 8 || (major === 8 && minor === 0 && patch < 13))
  const tableCharset = String(t.CHARSET ?? '')
  const tableCollation = String(t.TABLE_COLLATION ?? '')
  const cols = await objects(
    id,
    `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT, CHARACTER_SET_NAME, COLLATION_NAME, GENERATION_EXPRESSION
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
    [db, table]
  )
  const columns = cols.map((c) => {
    const extra = String(c.EXTRA ?? '')
    const nullable = c.IS_NULLABLE === 'YES'
    const generated = String(c.GENERATION_EXPRESSION ?? '')
    // charset / collation inherited from the table are left blank, as the user wrote them
    const charset =
      c.CHARACTER_SET_NAME && c.CHARACTER_SET_NAME !== tableCharset
        ? String(c.CHARACTER_SET_NAME)
        : ''
    const collation =
      c.COLLATION_NAME && (charset || c.COLLATION_NAME !== tableCollation)
        ? String(c.COLLATION_NAME)
        : ''
    return {
      origName: String(c.COLUMN_NAME),
      name: String(c.COLUMN_NAME),
      ...parseColumnType(String(c.COLUMN_TYPE)),
      notNull: !nullable,
      autoIncrement: /auto_increment/i.test(extra),
      default: generated
        ? ''
        : maria
          ? mariaDefaultText(c.COLUMN_DEFAULT as string | null)
          : defaultText(
              c.COLUMN_DEFAULT as string | null,
              extra,
              nullable,
              legacy && /^(timestamp|datetime)/i.test(String(c.COLUMN_TYPE))
            ),
      // MariaDB spells it current_timestamp()
      onUpdate: (/on update (\S+)/i.exec(extra)?.[1] ?? '').replace(
        /^current_timestamp\((\d*)\)$/i,
        (_m, fsp: string) => (fsp ? `CURRENT_TIMESTAMP(${fsp})` : 'CURRENT_TIMESTAMP')
      ),
      charset,
      collation,
      comment: String(c.COLUMN_COMMENT ?? ''),
      generated,
      stored: /STORED GENERATED/i.test(extra)
    }
  })
  const idxRows = await objects(id, `SHOW INDEX FROM ${q(table)} FROM ${q(db)}`)
  const indexes: IndexDef[] = []
  for (const r of idxRows) {
    const name = String(r.Key_name)
    let i = indexes.find((x) => x.origName === name)
    if (!i) {
      const type = String(r.Index_type)
      i = {
        origName: name,
        name,
        kind:
          name === 'PRIMARY'
            ? 'PRIMARY'
            : type === 'FULLTEXT'
              ? 'FULLTEXT'
              : type === 'SPATIAL'
                ? 'SPATIAL'
                : Number(r.Non_unique) === 0
                  ? 'UNIQUE'
                  : 'INDEX',
        columns: [],
        comment: String(r.Index_comment ?? ''),
        method: type === 'BTREE' || type === 'HASH' ? type : ''
      }
      indexes.push(i)
    }
    i.columns.push(
      r.Column_name === null
        ? `(${r.Expression})`
        : r.Sub_part
          ? `${r.Column_name}(${r.Sub_part})`
          : String(r.Column_name)
    )
  }
  const fkRows = await objects(
    id,
    `SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA, k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, r.UPDATE_RULE, r.DELETE_RULE
       FROM information_schema.KEY_COLUMN_USAGE k
       JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
      WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
    [db, table]
  )
  const foreignKeys: ForeignKeyDef[] = []
  for (const r of fkRows) {
    const name = String(r.CONSTRAINT_NAME)
    let f = foreignKeys.find((x) => x.origName === name)
    if (!f) {
      f = {
        origName: name,
        name,
        columns: [],
        refDb: String(r.REFERENCED_TABLE_SCHEMA),
        refTable: String(r.REFERENCED_TABLE_NAME),
        refColumns: [],
        onDelete: String(r.DELETE_RULE ?? ''),
        onUpdate: String(r.UPDATE_RULE ?? '')
      }
      foreignKeys.push(f)
    }
    f.columns.push(String(r.COLUMN_NAME))
    f.refColumns.push(String(r.REFERENCED_COLUMN_NAME))
  }
  return {
    db,
    name: table,
    columns,
    indexes,
    foreignKeys,
    options: {
      engine: String(t.ENGINE ?? ''),
      charset: tableCharset,
      collation: tableCollation,
      comment: String(t.TABLE_COMMENT ?? ''),
      autoIncrement: t.AUTO_INCREMENT === null ? '' : String(t.AUTO_INCREMENT),
      // only an explicit ROW_FORMAT (in CREATE_OPTIONS) is shown; the reported one is just the default
      rowFormat: /row_format=(\w+)/i.exec(String(t.CREATE_OPTIONS ?? ''))?.[1]?.toUpperCase() ?? '',
      // the other explicit table options also appear in CREATE_OPTIONS ("max_rows=100 checksum=1 …")
      checksum: /\bchecksum=1\b/i.test(String(t.CREATE_OPTIONS ?? '')) ? '1' : '',
      delayKeyWrite: /\bdelay_key_write=1\b/i.test(String(t.CREATE_OPTIONS ?? '')) ? '1' : '',
      avgRowLength: /avg_row_length=(\d+)/i.exec(String(t.CREATE_OPTIONS ?? ''))?.[1] ?? '',
      maxRows: /max_rows=(\d+)/i.exec(String(t.CREATE_OPTIONS ?? ''))?.[1] ?? '',
      minRows: /min_rows=(\d+)/i.exec(String(t.CREATE_OPTIONS ?? ''))?.[1] ?? ''
    }
  }
}

export interface ServerLists {
  engines: string[]
  charsets: { name: string; collation: string }[]
  collations: { name: string; charset: string }[]
}

export async function serverLists(id: string): Promise<ServerLists> {
  const engines = (await objects(id, 'SHOW ENGINES'))
    .filter((e) => e.Support !== 'NO')
    .map((e) => String(e.Engine))
  const charsets = (await objects(id, 'SHOW CHARACTER SET')).map((c) => ({
    name: String(c.Charset),
    collation: String(c['Default collation'])
  }))
  const collations = (await objects(id, 'SHOW COLLATION')).map((c) => ({
    name: String(c.Collation),
    charset: String(c.Charset)
  }))
  const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name)
  return {
    engines: engines.sort(),
    charsets: charsets.sort(byName),
    collations: collations.sort(byName)
  }
}

export type ObjectKind = 'db' | 'table' | 'view' | 'procedure' | 'function' | 'trigger' | 'event'

/** The CREATE statement of any object, as SHOW CREATE … reports it. */
/** sql_mode an object was created under, from the most recent objectDdl call (routines, triggers, events) */
let lastSqlMode = ''

export async function objectDdl(
  id: string,
  kind: ObjectKind,
  db: string,
  name: string
): Promise<string> {
  if (ch.has(id)) return ch.objectDdl(id, db, name)
  const what = {
    db: 'DATABASE',
    table: 'TABLE',
    view: 'VIEW',
    procedure: 'PROCEDURE',
    function: 'FUNCTION',
    trigger: 'TRIGGER',
    event: 'EVENT'
  }[kind]
  const target = kind === 'db' ? q(db) : `${q(db)}.${q(name)}`
  const [row] = await objects(id, `SHOW CREATE ${what} ${target}`)
  const key = Object.keys(row ?? {}).find((k) =>
    /^Create (Table|View|Procedure|Function|Event|Database)$|^SQL Original Statement$/.test(k)
  )
  const ddl = key ? row[key] : null
  if (ddl === null || ddl === undefined)
    throw new Error(`No definition available for ${db}.${name} (missing privileges?)`)
  lastSqlMode = String(row.sql_mode ?? '')
  return String(ddl)
}

// ---------- streaming ----------

interface CoreQuery {
  on(event: 'error', cb: (e: Error) => void): CoreQuery
  on(event: 'fields', cb: (f: FieldPacket[]) => void): CoreQuery
  on(event: 'result', cb: (r: unknown[]) => void): CoreQuery
  on(event: 'end', cb: () => void): CoreQuery
}
interface CoreConn {
  query(o: { sql: string; rowsAsArray: boolean }): CoreQuery
  pause(): void
  resume(): void
}

export function toExportValue(v: unknown): ExportValue {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'bigint') return v.toString()
  if (Buffer.isBuffer(v)) return { hex: v.toString('hex') }
  return JSON.stringify(v)
}

/** Runs a SELECT on the session and hands every row to `row`, pausing MySQL while the file catches up. */
function streamRows(
  id: string,
  sql: string,
  out: Writable,
  fields: (f: FieldPacket[]) => void,
  row: (r: unknown[]) => string
): Promise<number> {
  const core = (session(id).conn as unknown as { connection: CoreConn }).connection
  return new Promise((resolve, reject) => {
    let n = 0
    core
      .query({ sql, rowsAsArray: true })
      .on('error', (e) => reject(mysqlError(e)))
      .on('fields', fields)
      .on('result', (r) => {
        n++
        if (!out.write(row(r))) {
          core.pause()
          out.once('drain', () => core.resume())
        }
      })
      .on('end', () => resolve(n))
  })
}

/**
 * Opens `file` for writing. A missing folder or a read-only location becomes a normal error for the
 * dialog to show — an unhandled stream 'error' would crash the main process and leave the dialog hanging.
 */
async function openOut(file: string, xlsxSheet?: string): Promise<Writable> {
  const out = createWriteStream(file, 'utf8')
  try {
    await new Promise<void>((res, rej) => {
      out.once('ready', () => res())
      out.once('error', rej)
    })
  } catch (e) {
    const code = (e as { code?: string }).code
    const why =
      code === 'ENOENT'
        ? 'the folder does not exist'
        : code === 'EACCES' || code === 'EPERM'
          ? 'access is denied'
          : code === 'EISDIR'
            ? 'it is a folder'
            : (e as Error).message
    throw new Error(`Cannot write to ${file}: ${why}.`, { cause: e })
  }
  // later errors (disk full, …) surface through write() / finish() instead of crashing the app
  out.on('error', () => {})
  if (xlsxSheet === undefined) return out
  const xlsx = new XlsxFile(out, xlsxSheet)
  xlsx.on('error', () => {})
  return xlsx
}

// column type codes of the MySQL protocol
const NUMBER_TYPES = new Set([0, 1, 2, 3, 4, 5, 8, 9, 13, 246])
const DATE_TYPES = new Set([10, 14])
const DATETIME_TYPES = new Set([7, 12])

/** What a result column holds, from the server's description of it (for .xlsx cells and fixed-length text). */
function columnMeta(f: FieldPacket): ColumnMeta {
  const t = f.columnType as number
  // columnLength counts bytes: a character takes up to 4 (utf8mb4), 3 (utf8mb3) or 1 byte
  const cs = f.characterSet as number
  const bytes = cs === 45 || cs === 46 || cs >= 224 ? 4 : cs === 33 || cs === 83 || (cs >= 192 && cs <= 215) ? 3 : 1
  return {
    kind: NUMBER_TYPES.has(t) ? 'number' : DATE_TYPES.has(t) ? 'date' : DATETIME_TYPES.has(t) ? 'datetime' : 'text',
    width: Math.ceil((f.columnLength as number) / bytes)
  }
}

const write = (out: Writable, s: string): Promise<void> =>
  new Promise((res, rej) => {
    const ok = out.write(s, (e) => e && rej(e))
    if (ok) res()
    else out.once('drain', () => res())
  })
const finish = (out: Writable): Promise<void> =>
  new Promise((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())))

/** SQLyog's "Export As": every row of `sql` written to `file` in the chosen format. */
/**
 * Result columns that are generated columns of their table (as the server describes the statement without
 * running it). INSERTs cannot set them, so Export As SQL leaves them out.
 */
type DescribedColumn = FieldPacket & { orgName: string; schema: string }

async function generatedColumns(id: string, sql: string): Promise<Set<number>> {
  const skip = new Set<number>()
  try {
    const ps = await session(id).conn.prepare(sql)
    // mysql2 keeps the described columns on the statement (not in its typings)
    const described = (ps as unknown as { statement: { columns?: DescribedColumn[] } }).statement
    const cols = described.columns ?? []
    await ps.close()
    const tables = new Map<string, Set<string>>()
    for (const c of cols) {
      const key = `${c.schema}\u0000${c.orgTable}`
      if (!c.orgTable || tables.has(key)) continue
      const names = await column(
        id,
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND GENERATION_EXPRESSION <> ''",
        [String(c.schema), String(c.orgTable)]
      )
      tables.set(key, new Set(names))
    }
    cols.forEach((c, i) => {
      if (tables.get(`${c.schema}\u0000${c.orgTable}`)?.has(c.orgName)) skip.add(i)
    })
  } catch {
    // a statement that cannot be prepared is exported as it is
  }
  return skip
}

/** The session's isolation level. The variable is tx_isolation before MySQL 5.7.20 and MariaDB 11.1. */
async function isolationLevel(id: string): Promise<string> {
  for (const v of ['transaction_isolation', 'tx_isolation'])
    try {
      return String(((await run(id, `SELECT @@SESSION.${v}`))[0] as Cell[][])[0][0])
    } catch {
      // unknown variable: try the other name
    }
  return 'REPEATABLE-READ'
}

/** Names of a statement's result columns and, when it reads one table only, that table (nothing is run). */
export async function describeQuery(
  id: string,
  sql: string
): Promise<{ columns: string[]; table: { db: string; name: string } | null }> {
  if (ch.has(id)) return ch.describeQuery(id, sql)
  const ps = await session(id).conn.prepare(sql)
  const cols = ((ps as unknown as { statement: { columns?: DescribedColumn[] } }).statement
    .columns ?? []) as DescribedColumn[]
  await ps.close()
  const tables = new Set(
    cols.filter((c) => c.orgTable).map((c) => `${c.schema}\u0000${c.orgTable}`)
  )
  const one = tables.size === 1 ? [...tables][0].split('\u0000') : null
  return {
    columns: cols.map((c) => c.name),
    table: one ? { db: one[0], name: one[1] } : null
  }
}

/** Export from a ClickHouse connection: the same writers, rows streamed in batches. */
async function exportQueryClickHouse(
  id: string,
  sql: string,
  o: ExportOptions,
  file: string,
  progress: Progress
): Promise<number> {
  const out = await openOut(file, o.format === 'excel' ? o.sql.table : undefined)
  try {
    let w: Writer | null = null
    let keep: number[] = []
    let n = 0
    const total = await ch.streamRows(
      id,
      sql,
      (names) => {
        keep = names.flatMap((c, i) => (!o.fields?.length || o.fields.includes(c) ? [i] : []))
        w = writer(
          keep.map((i) => names[i]),
          o
        )
        out.write(w.header())
      },
      async (rows) => {
        n += rows.length
        progress(`${n} rows exported…`)
        await write(out, rows.map((r) => w!.row(keep.map((i) => toExportValue(r[i])))).join(''))
      }
    )
    if (!w) throw new Error('The statement does not return rows.')
    await write(out, (w as Writer).footer())
    await finish(out)
    const warn = (w as Writer).warning?.()
    if (warn) throw new Error(warn) // the file is complete as far as it goes
    return total
  } catch (e) {
    out.destroy()
    throw e
  }
}

export async function exportQuery(
  id: string,
  sql: string,
  o: ExportOptions,
  file: string,
  progress: Progress
): Promise<number> {
  if (ch.has(id)) return exportQueryClickHouse(id, sql, o, file, progress)
  const out = await openOut(file, o.format === 'excel' ? o.sql.table : undefined)
  let w: Writer | null = null
  try {
    let n = 0
    const skip = o.format === 'sql' ? await generatedColumns(id, sql) : new Set<number>()
    const wantsFields = !!o.fields?.length
    const wantsStructure = o.format === 'sql' && !!o.sql.structure
    const desc =
      wantsFields || wantsStructure ? await describeQuery(id, sql).catch(() => null) : null
    if (wantsFields && desc)
      desc.columns.forEach((name, i) => {
        if (!o.fields!.includes(name)) skip.add(i)
      })
    if (wantsStructure && desc?.table) {
      const ddl = await objectDdl(id, 'table', desc.table.db, desc.table.name)
      // the INSERTs may name another table: the CREATE follows it
      const target = o.sql.table || desc.table.name
      await write(
        out,
        `DROP TABLE IF EXISTS ${q(target)};\n${ddl.replace(/^CREATE TABLE\s+`(?:[^`]|``)+`/, `CREATE TABLE ${q(target)}`)};\n\n`
      )
    }
    const kept = <T>(xs: T[]): T[] => xs.filter((_, i) => !skip.has(i))
    const rows = await streamRows(
      id,
      sql,
      out,
      (f) => {
        w = writer(
          kept(f).map((x) => x.name),
          o,
          kept(f).map(columnMeta)
        )
        out.write(w.header())
      },
      (r) => {
        if (++n % 5000 === 0) progress(`${n} rows exported…`)
        return w!.row(kept(r).map(toExportValue))
      }
    )
    if (!w) throw new Error('The statement does not return rows.')
    out.write((w as Writer).footer())
    await finish(out)
    const warn = (w as Writer).warning?.()
    if (warn) throw new Error(warn) // the file is complete as far as it goes
    return rows
  } catch (e) {
    out.destroy()
    throw e
  }
}

// ---------- Backup Database As SQL Dump ----------

export interface DumpOptions {
  /** base tables to dump */
  tables: string[]
  views: boolean
  procedures: boolean
  functions: boolean
  triggers: boolean
  events: boolean
  structure: boolean
  data: boolean
  createDb: boolean
  useDb: boolean
  drop: boolean
  /** rows per INSERT */
  bulk: number
  /** read every table from one consistent InnoDB snapshot (a dump of a live database stays consistent) */
  singleTransaction?: boolean
  /** LOCK TABLES … READ on every table and view while dumping (for MyISAM) */
  lockTables?: boolean
  /** FLUSH LOGS before the dump, so the binary log position matches it */
  flushLogs?: boolean
  /** Copy Database: keep going after a statement fails and report every error at the end */
  continueOnError?: boolean
}

const stripDefiner = (s: string): string =>
  s.replace(/\bDEFINER\s*=\s*(`[^`]*`|'[^']*'|[^\s@]+)@(`[^`]*`|'[^']*'|\S+)\s+/i, '')

/** Views in an order where each comes after the views it selects from. */
async function viewsInOrder(id: string, db: string): Promise<string[]> {
  const views = await column(
    id,
    "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'VIEW' ORDER BY 1",
    [db]
  )
  let deps: Row[] = []
  try {
    deps = await objects(
      id,
      'SELECT VIEW_NAME, TABLE_NAME FROM information_schema.VIEW_TABLE_USAGE WHERE VIEW_SCHEMA = ? AND TABLE_SCHEMA = ?',
      [db, db]
    )
  } catch {
    // VIEW_TABLE_USAGE needs MySQL 8.0.13+; fall back to alphabetical order
  }
  const done: string[] = []
  const visit = (v: string, path: Set<string>): void => {
    if (done.includes(v) || path.has(v)) return
    path.add(v)
    for (const d of deps.filter((x) => x.VIEW_NAME === v)) {
      const t = String(d.TABLE_NAME)
      if (views.includes(t)) visit(t, path)
    }
    done.push(v)
  }
  for (const v of views) visit(v, new Set())
  return done
}

export async function dumpDatabase(
  id: string,
  db: string,
  o: DumpOptions,
  file: string,
  progress: Progress
): Promise<void> {
  const out = await openOut(file)
  const w = (s: string): Promise<void> => write(out, s)
  let snapshot = false
  let locked = false
  let isolation = ''
  try {
    if (o.flushLogs) await run(id, 'FLUSH LOGS')
    if (o.singleTransaction) {
      isolation = (await isolationLevel(id)).replace('-', ' ')
      await run(id, 'SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      await run(id, 'START TRANSACTION WITH CONSISTENT SNAPSHOT')
      snapshot = true
    } else if (o.lockTables) {
      // everything in the schema, views included, because SHOW CREATE VIEW reads their base tables
      const all = (await run(id, `SHOW FULL TABLES FROM ${q(db)}`))[0] as Cell[][]
      if (all.length) {
        await run(
          id,
          `LOCK TABLES ${all.map((t) => `${q(db)}.${q(String(t[0]))} READ`).join(', ')}`
        )
        locked = true
      }
    }
    const version = String(((await run(id, 'SELECT VERSION()'))[0] as Cell[][])[0][0])
    await w(
      `/*\nSQLHarbor SQL dump\nMySQL ${version}\nDatabase: ${db}\nDate: ${new Date().toISOString()}\n*/\n\n` +
        '/*!40101 SET NAMES utf8mb4 */;\n' +
        "/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;\n" +
        '/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;\n' +
        '/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;\n'
    )
    if (o.createDb) {
      const ddl = await objectDdl(id, 'db', db, db)
      await w(
        '\n' +
          ddl.replace(/^CREATE DATABASE /i, 'CREATE DATABASE /*!32312 IF NOT EXISTS*/ ') +
          ';\n'
      )
    }
    if (o.useDb) await w(`\nUSE ${q(db)};\n`)

    for (const table of o.tables) {
      progress(`Dumping ${table}…`)
      if (o.structure) {
        await w(`\n/*Table structure for table ${q(table)} */\n\n`)
        if (o.drop) await w(`DROP TABLE IF EXISTS ${q(table)};\n\n`)
        await w((await objectDdl(id, 'table', db, table)) + ';\n')
      }
      if (o.data) {
        // generated columns compute their own values and cannot be inserted
        const cols = await column(
          id,
          "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COALESCE(GENERATION_EXPRESSION, '') = '' ORDER BY ORDINAL_POSITION",
          [db, table]
        )
        if (!cols.length) continue
        await w(`\n/*Data for the table ${q(table)} */\n\n`)
        const head = `INSERT INTO ${q(table)} (${cols.map((c) => q(c)).join(', ')}) VALUES\n`
        let inBatch = 0
        let bytes = 0
        const n = await streamRows(
          id,
          `SELECT ${cols.map((c) => q(c)).join(', ')} FROM ${q(db)}.${q(table)}`,
          out,
          () => {},
          (r) => {
            const values = `(${r.map((v) => sqlLiteral(toExportValue(v))).join(', ')})`
            // a new INSERT every `bulk` rows or ~1 MB, so restores stay under max_allowed_packet
            const start = inBatch === 0 || inBatch >= o.bulk || bytes > 1_000_000
            const prefix = start ? (inBatch ? ';\n' : '') + head : ',\n'
            if (start) {
              inBatch = 0
              bytes = 0
            }
            inBatch++
            bytes += values.length
            return prefix + values
          }
        )
        if (n) await w(';\n')
      }
    }

    if (o.views && o.structure) {
      for (const v of await viewsInOrder(id, db)) {
        await w(`\n/*View structure for view ${q(v)} */\n\n`)
        if (o.drop) await w(`DROP TABLE IF EXISTS ${q(v)};\nDROP VIEW IF EXISTS ${q(v)};\n\n`)
        await w(stripDefiner(await objectDdl(id, 'view', db, v)) + ';\n')
      }
    }

    // routines, triggers and events have bodies with ';' inside, so they go between DELIMITER $$
    const block = async (
      kind: ObjectKind,
      title: string,
      names: string[],
      drop: string
    ): Promise<void> => {
      for (const name of names) {
        let ddl: string
        try {
          ddl = stripDefiner(await objectDdl(id, kind, db, name))
        } catch (e) {
          await w(`\n/* ${title} ${q(name)} skipped: ${(e as Error).message} */\n`)
          continue
        }
        // the body is stored for the sql_mode it was created under, so it is restored under that mode too
        const mode = lastSqlMode.replace(/'/g, "''")
        await w(`\n/* ${title} structure for ${q(name)} */\n\nDELIMITER $$\n\n`)
        if (mode)
          await w(
            `/*!50003 SET @saved_sql_mode = @@sql_mode */$$\n/*!50003 SET sql_mode = '${mode}' */$$\n`
          )
        if (o.drop) await w(`DROP ${drop} IF EXISTS ${q(name)}$$\n`)
        await w(`${ddl}$$\n`)
        if (mode) await w('/*!50003 SET sql_mode = @saved_sql_mode */$$\n')
        await w('\nDELIMITER ;\n')
      }
    }
    if (o.triggers && o.structure && o.tables.length) {
      const names = await column(
        id,
        `SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE IN (${o.tables.map(() => '?').join(',')}) ORDER BY EVENT_OBJECT_TABLE, ACTION_ORDER`,
        [db, ...o.tables]
      )
      await block('trigger', 'Trigger', names, 'TRIGGER')
    }
    const routines = (type: string): Promise<string[]> =>
      column(
        id,
        'SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = ? ORDER BY 1',
        [db, type]
      )
    if (o.procedures && o.structure)
      await block('procedure', 'Procedure', await routines('PROCEDURE'), 'PROCEDURE')
    if (o.functions && o.structure)
      await block('function', 'Function', await routines('FUNCTION'), 'FUNCTION')
    if (o.events && o.structure) {
      const names = await column(
        id,
        'SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY 1',
        [db]
      )
      await block('event', 'Event', names, 'EVENT')
    }

    await w(
      '\n/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;\n' +
        '/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;\n' +
        '/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;\n'
    )
    await finish(out)
  } catch (e) {
    out.destroy()
    throw e
  } finally {
    // the dump ran on the user's own connection: give it back the way it was
    if (snapshot) await run(id, 'COMMIT').catch(() => {})
    if (locked) await run(id, 'UNLOCK TABLES').catch(() => {})
    if (isolation)
      await run(id, `SET SESSION TRANSACTION ISOLATION LEVEL ${isolation}`).catch(() => {})
  }
}

// ---------- Execute SQL Script ----------

export interface ScriptResult {
  total: number
  executed: number
  errors: { index: number; sql: string; error: string }[]
}

/**
 * Runs every statement of a .sql file (DELIMITER aware), like SQLyog's Execute SQL Script. The file is read in
 * 4 MB pieces, so a multi-GB dump never has to fit in memory (only the single statement being assembled does).
 */
export async function runScript(
  id: string,
  file: string,
  abortOnError: boolean,
  progress: Progress
): Promise<ScriptResult> {
  const size = (await stat(file)).size
  const res: ScriptResult = { total: 0, executed: 0, errors: [] }
  // dumps switch sql_mode and the key checks off for the restore and switch them back on their last lines;
  // an aborted script never reaches those lines, so the session's own settings are put back afterwards
  const [[mode, fk, uniq]] = (
    await run(
      id,
      'SELECT @@SESSION.sql_mode, @@SESSION.foreign_key_checks, @@SESSION.unique_checks'
    )
  )[0] as Cell[][]
  let last = 0
  let read = 0
  let stop = false
  const runAll = async (stmts: { sql: string }[]): Promise<void> => {
    for (const s of stmts) {
      res.total++
      try {
        await query(id, s.sql)
        res.executed++
      } catch (e) {
        res.errors.push({ index: res.total, sql: s.sql.slice(0, 300), error: (e as Error).message })
        if (abortOnError) {
          stop = true
          return
        }
      }
      if (Date.now() - last > 250) {
        last = Date.now()
        const mb = (n: number): string => (n / 1048576).toFixed(n < 10485760 ? 1 : 0)
        progress(`${mb(read)} of ${mb(size)} MB, ${res.total} statements…`)
      }
    }
  }
  try {
    const decoder = new TextDecoder('utf-8')
    let buf = ''
    let delim = ';'
    for await (const piece of createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) {
      read += (piece as Buffer).length
      let text = decoder.decode(piece as Buffer, { stream: true })
      if (read === (piece as Buffer).length && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
      buf += text
      const c = splitChunk(buf, delim, false)
      buf = c.rest
      delim = c.delim
      await runAll(c.stmts)
      if (stop) break
    }
    if (!stop) await runAll(splitChunk(buf + decoder.decode(), delim, true).stmts)
  } finally {
    await run(
      id,
      `SET SESSION sql_mode = ${mysql.escape(String(mode))}, foreign_key_checks = ${Number(fk)}, unique_checks = ${Number(uniq)}`
    ).catch(() => {})
  }
  return res
}

// ---------- Create Schema For Database In HTML ----------

const html = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

export async function schemaHtml(id: string, db: string, file: string): Promise<void> {
  const tables = await objects(
    id,
    'SELECT TABLE_NAME, TABLE_TYPE, ENGINE, TABLE_ROWS, TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
    [db]
  )
  const cols = await objects(
    id,
    'SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA, COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION',
    [db]
  )
  const idx = await objects(
    id,
    'SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS COLS FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE ORDER BY TABLE_NAME, INDEX_NAME',
    [db]
  )
  const out = await openOut(file)
  await write(
    out,
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Schema: ${html(db)}</title>
<style>body{font:13px Segoe UI,sans-serif;margin:24px}table{border-collapse:collapse;margin:6px 0 24px}td,th{border:1px solid #ccc;padding:3px 8px;text-align:left}th{background:#f0f0f0}h2{margin-bottom:2px}.muted{color:#777}</style>
</head><body><h1>Database: ${html(db)}</h1><ul>${tables.map((t) => `<li><a href="#${html(t.TABLE_NAME)}">${html(t.TABLE_NAME)}</a></li>`).join('')}</ul>\n`
  )
  for (const t of tables) {
    const name = t.TABLE_NAME
    await write(
      out,
      `<h2 id="${html(name)}">${html(name)}</h2><div class="muted">${html(t.TABLE_TYPE)}${t.ENGINE ? ', ' + html(t.ENGINE) : ''}${t.TABLE_ROWS !== null ? `, ~${html(t.TABLE_ROWS)} rows` : ''}${t.TABLE_COMMENT ? ' — ' + html(t.TABLE_COMMENT) : ''}</div>
<table><tr><th>Column</th><th>Type</th><th>Null</th><th>Key</th><th>Default</th><th>Extra</th><th>Comment</th></tr>${cols
        .filter((c) => c.TABLE_NAME === name)
        .map(
          (c) =>
            `<tr><td>${html(c.COLUMN_NAME)}</td><td>${html(c.COLUMN_TYPE)}</td><td>${html(c.IS_NULLABLE)}</td><td>${html(c.COLUMN_KEY)}</td><td>${c.COLUMN_DEFAULT === null ? '<i class="muted">NULL</i>' : html(c.COLUMN_DEFAULT)}</td><td>${html(c.EXTRA)}</td><td>${html(c.COLUMN_COMMENT)}</td></tr>`
        )
        .join('')}</table>`
    )
    const ti = idx.filter((i) => i.TABLE_NAME === name)
    if (ti.length)
      await write(
        out,
        `<table><tr><th>Index</th><th>Unique</th><th>Columns</th></tr>${ti
          .map(
            (i) =>
              `<tr><td>${html(i.INDEX_NAME)}</td><td>${Number(i.NON_UNIQUE) ? 'No' : 'Yes'}</td><td>${html(i.COLS)}</td></tr>`
          )
          .join('')}</table>\n`
      )
  }
  await write(out, '</body></html>\n')
  await finish(out)
}

// ---------- Import CSV Data (Ctrl+Shift+M) ----------

export interface CsvImportOptions extends CsvReadOptions {
  /** table columns, in the order of the file's fields */
  columns: string[]
  mode: 'insert' | 'ignore' | 'replace'
  /** rows per INSERT */
  bulk: number
}

/** Imports a CSV file with batched INSERTs (works without LOAD DATA LOCAL being enabled on the server). */
export async function importCsv(
  id: string,
  db: string,
  table: string,
  file: string,
  o: CsvImportOptions,
  progress: Progress
): Promise<number> {
  if (!o.columns.length) throw new Error('Choose the columns to import into.')
  const size = (await stat(file)).size
  let enc = o.encoding || 'utf-8'
  if (enc === 'utf-8') {
    // not valid UTF-8 (an old Windows export): read it as Windows-1252 instead of importing U+FFFD garbage
    const head = Buffer.alloc(Math.min(size, 1048576))
    const fh = await open(file, 'r')
    try {
      await fh.read(head, 0, head.length, 0)
    } finally {
      await fh.close()
    }
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true })
    } catch {
      enc = 'windows-1252'
    }
  }
  const target = `${q(db)}.${q(table)}`
  let imported = 0 // rows safely in the table
  let seen = 0 // data rows read so far (after the skipped lines)
  let skipped = 0
  const insert = async (batch: (string | null)[][]): Promise<void> => {
    try {
      await run(id, insertSql(target, o.columns, batch, o.mode))
      imported += batch.length
    } catch (e) {
      // the batch was rolled back: find the exact row by importing it one row at a time
      for (const [k, row] of batch.entries()) {
        try {
          await run(id, insertSql(target, o.columns, [row], o.mode))
          imported++
        } catch (e2) {
          throw new Error(
            `Row ${seen - batch.length + k + 1} of the data (after the skipped lines): ${(e2 as Error).message}\n${imported} row(s) before it were imported.`,
            { cause: e2 }
          )
        }
      }
      void e // every row went in alone (the batch only failed on size, say): carry on
    }
  }
  let pending: (string | null)[][] = []
  const take = async (rows: (string | null)[][]): Promise<void> => {
    for (const r of rows) {
      if (skipped < o.skipLines) {
        skipped++
        continue
      }
      pending.push(r)
      seen++
      if (pending.length >= o.bulk) {
        const batch = pending
        pending = []
        await insert(batch)
      }
    }
  }
  const decoder = new TextDecoder(enc)
  let buf = ''
  let read = 0
  for await (const piece of createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) {
    read += (piece as Buffer).length
    let text = decoder.decode(piece as Buffer, { stream: true })
    if (read === (piece as Buffer).length && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    const c = parseCsvChunk(buf + text, o, false)
    buf = c.rest
    await take(c.rows)
    progress(
      `${imported} rows imported (${Math.round((read / Math.max(size, 1)) * 100)}% of the file)…`
    )
  }
  await take(parseCsvChunk(buf + decoder.decode(), o, true).rows)
  if (pending.length) await insert(pending)
  progress(`${imported} rows imported…`)
  return imported
}

// ---------- Copy Database / Table(s) To Different Host/Database ----------

/**
 * Copies tables (and optionally views/routines/triggers/events) from one connection's database to
 * another's (or another database on the same connection): a dump replayed on the target.
 */
export async function copyDatabase(
  srcId: string,
  srcDb: string,
  dstId: string,
  dstDb: string,
  o: DumpOptions,
  progress: Progress
): Promise<ScriptResult> {
  const tmp = join(tmpdir(), `sqlharbor-copy-${randomUUID()}.sql`)
  const dst = session(dstId)
  const before = dst.cfg.database
  try {
    await dumpDatabase(srcId, srcDb, { ...o, createDb: false, useDb: false }, tmp, progress)
    await query(dstId, `CREATE DATABASE IF NOT EXISTS ${q(dstDb)}`)
    await query(dstId, `USE ${q(dstDb)}`)
    progress('Writing to the target…')
    return await runScript(dstId, tmp, !o.continueOnError, progress)
  } finally {
    await unlink(tmp).catch(() => {})
    // put the target session back on the database it was using
    if (before && before !== dstDb) await query(dstId, `USE ${q(before)}`).catch(() => {})
  }
}

// ---------- User Manager ----------

export async function listUsers(id: string): Promise<{ user: string; host: string }[]> {
  const rows = await objects(id, 'SELECT User, Host FROM mysql.user ORDER BY User, Host')
  return rows.map((r) => ({ user: String(r.User), host: String(r.Host) }))
}

export async function userDef(id: string, user: string, host: string): Promise<UserDef> {
  const [u] = await objects(id, 'SELECT * FROM mysql.user WHERE User = ? AND Host = ?', [
    user,
    host
  ])
  if (!u) throw new Error(`User '${user}'@'${host}' not found.`)
  const global = GLOBAL_PRIVS.filter((p) => u[PRIV_COLUMNS[p]] === 'Y')
  const limits = {
    queries: String(u.max_questions ?? 0),
    updates: String(u.max_updates ?? 0),
    connections: String(u.max_connections ?? 0),
    userConnections: String(u.max_user_connections ?? 0)
  }
  const dbs: Record<string, string[]> = {}
  for (const r of await objects(id, 'SELECT * FROM mysql.db WHERE User = ? AND Host = ?', [
    user,
    host
  ]))
    dbs[String(r.Db)] = DB_PRIVS.filter((p) => r[PRIV_COLUMNS[p]] === 'Y')
  return { user, host, password: '', global, dbs, limits }
}
