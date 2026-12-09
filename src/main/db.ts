import * as ch from './clickhouse'
import { duplicateForeignKeys } from '../shared/ddl'
import * as ssm from './ssm'
import mysql from 'mysql2/promise'
import type { Connection, ConnectionOptions, FieldPacket, ResultSetHeader } from 'mysql2/promise'
import { readFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { Client } from 'ssh2'
import type { Duplex } from 'stream'
import type {
  ApplyResult,
  Cell,
  ColumnInfo,
  ConnConfig,
  DbObjects,
  DbTables,
  DuplicateOptions,
  EditValue,
  IndexInfo,
  OkResult,
  QueryResponse,
  ResultSet,
  RowChange,
  RowKey,
  SessionInfo,
  SslOptions
} from '../shared/types'

const q = mysql.escapeId

export interface Session {
  conn: Connection
  cfg: ConnConfig
  /** the server's max_allowed_packet, checked before sending so an oversized statement fails cleanly */
  maxPacket: number
  lastUsed?: number
}

const sessions = new Map<string, Session>()

/** Turn the SSL tab's file paths into mysql2's `ssl` option (undefined = plain connection). */
export function buildSsl(s: SslOptions): ConnectionOptions['ssl'] {
  if (!s.enabled) return undefined
  const read = (p: string): Buffer | undefined => (p.trim() ? readFileSync(p.trim()) : undefined)
  // Like SQLyog/libmysql: the certificate chain is checked only when "verify" is on, the hostname never
  // (mysql2 only checks it with `verifyIdentity`).
  return {
    ca: read(s.ca),
    cert: read(s.cert),
    key: read(s.key),
    ciphers: s.cipher.trim() || undefined,
    rejectUnauthorized: s.verify
  }
}

function options(cfg: ConnConfig): ConnectionOptions {
  return {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database || undefined,
    compress: cfg.compress,
    connectTimeout: cfg.connectTimeout * 1000,
    ssl: buildSsl(cfg.ssl),
    ...(cfg.keepAlive
      ? { enableKeepAlive: true, keepAliveInitialDelay: cfg.keepAlive * 1000 }
      : {}),
    // the driver turns IGNORE_SPACE on by default, which makes `CREATE TABLE count (...)` a syntax error
    flags: ['-IGNORE_SPACE'],
    dateStrings: true,
    // JSON columns come back as their stored text: parsing would round numbers beyond 2^53 and reformat them
    jsonStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    charset: 'utf8mb4',
    // the client-side statement splitter sends one statement per call; CALL may still return several sets
    multipleStatements: false
  }
}

/** Prefix MySQL errors the way SQLyog shows them: "Error Code: 1064". */
export function mysqlError(e: unknown): Error {
  const err = e as {
    errno?: number
    message?: string
    code?: string
    errors?: { message?: string }[]
  }
  // server errors (ER_…) carry MySQL's own error number
  if (err.errno && err.errno > 0 && !/^E[A-Z]+$/.test(err.code ?? ''))
    return new Error(`Error Code: ${err.errno}\n${err.message}`)
  // network errors: "localhost" tries IPv6 and IPv4, failing as an AggregateError with an empty message
  const detail =
    err.message || err.errors?.map((x) => x.message).join('; ') || err.code || String(e)
  if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT')
    return new Error(
      `Error Code: 2003\nCan't connect to MySQL server (${detail}).\nCheck that the server, or the SSH/SSM tunnel in front of it, is running and the port is right.`
    )
  if (err.code === 'ENOTFOUND')
    return new Error(`Error Code: 2005\nUnknown MySQL server host (${detail}).`)
  return new Error(detail)
}

// the SSH client that carries each tunnelled MySQL connection
const tunnels = new WeakMap<Connection, Client>()

// lets go of the shared SSM tunnel when the connection that used it closes
const ssmReleases = new WeakMap<Connection, () => void>()

function destroy(conn: Connection): void {
  conn.destroy()
  tunnels.get(conn)?.end()
  ssmReleases.get(conn)?.()
}

/** SSH tab: log in to the SSH host and forward a stream to MySQL host:port as seen from that host. */
function openTunnel(cfg: ConnConfig): Promise<{ client: Client; stream: Duplex }> {
  const s = cfg.ssh
  return new Promise((resolve, reject) => {
    const client = new Client()
    const fail = (e: Error): void => {
      client.end()
      reject(new Error('SSH: ' + e.message, { cause: e }))
    }
    client
      .on('ready', () =>
        client.forwardOut('127.0.0.1', 0, cfg.host, cfg.port, (err, stream) =>
          err ? fail(err) : resolve({ client, stream })
        )
      )
      .on('error', fail)
    try {
      client.connect({
        host: s.host,
        port: s.port,
        username: s.user,
        password: s.auth === 'password' ? s.password : undefined,
        privateKey: s.auth === 'key' ? readFileSync(s.privateKey) : undefined,
        passphrase: s.auth === 'key' && s.passphrase ? s.passphrase : undefined,
        readyTimeout: cfg.connectTimeout * 1000,
        keepaliveInterval: 30000
      })
    } catch (e) {
      fail(e as Error)
    }
  })
}

async function connect(cfg: ConnConfig): Promise<Connection> {
  let conn: Connection
  let tunnel: { client: Client; stream: Duplex } | undefined
  let via: Awaited<ReturnType<typeof ssm.acquire>> | undefined
  try {
    if (cfg.ssm?.enabled) via = await ssm.acquire(cfg)
    else if (cfg.ssh?.enabled) tunnel = await openTunnel(cfg)
    conn = await mysql.createConnection({
      ...options(cfg),
      ...(via ? { host: '127.0.0.1', port: via.port } : {}),
      stream: tunnel?.stream
    })
  } catch (e) {
    tunnel?.client.end()
    via?.release()
    throw mysqlError(e)
  }
  if (via) ssmReleases.set(conn, via.release)
  if (tunnel) {
    tunnels.set(conn, tunnel.client)
    tunnel.client.on('error', () => {}) // surfaces as a lost MySQL connection
  }
  conn.on('error', () => {}) // a dropped connection is detected and reported on the next query
  const startup = [
    ...(cfg.sqlMode?.trim() ? [`SET SESSION sql_mode = ${mysql.escape(cfg.sqlMode.trim())}`] : []),
    ...cfg.initCommands.split(';')
  ]
  for (const stmt of startup.map((x) => x.trim()).filter(Boolean)) {
    await conn.query(stmt).catch((e) => {
      destroy(conn)
      throw mysqlError(e)
    })
  }
  return conn
}

export async function scalar(conn: Connection, sql: string): Promise<string> {
  const [rows] = await conn.query<mysql.RowDataPacket[]>({ sql, rowsAsArray: true })
  return rows[0]?.[1] ?? rows[0]?.[0] ?? ''
}

async function describe(sessionId: string, conn: Connection): Promise<SessionInfo> {
  return {
    sessionId,
    serverVersion: await scalar(conn, 'SELECT VERSION()'),
    sslCipher: await scalar(conn, "SHOW SESSION STATUS LIKE 'Ssl_cipher'"),
    database: (await scalar(conn, 'SELECT DATABASE()')) ?? ''
  }
}

// ClickHouse takes its SSH client from here; the tunnel's own stream is not needed (it uses a local port)
const sshForClickHouse = async (cfg: ConnConfig): Promise<{ client: Client }> => {
  const t = await openTunnel(cfg)
  t.stream.destroy()
  return t
}

export async function testConnection(cfg: ConnConfig): Promise<SessionInfo> {
  if (cfg.kind === 'clickhouse') return ch.testConnection(cfg, sshForClickHouse)
  const conn = await connect(cfg)
  try {
    return await describe('', conn)
  } finally {
    destroy(conn)
  }
}

export async function openSession(cfg: ConnConfig): Promise<SessionInfo> {
  if (cfg.kind === 'clickhouse') {
    const info = await ch.openSession(cfg, sshForClickHouse)
    keepTunnelAlive(info.sessionId, cfg)
    return info
  }
  const conn = await connect(cfg)
  const id = randomUUID()
  const maxPacket = Number(await scalar(conn, 'SELECT @@max_allowed_packet')) || 0
  sessions.set(id, { conn, cfg, maxPacket })
  keepTunnelAlive(id, cfg)
  return describe(id, conn)
}

// SSM connections ping now and then: AWS ends an idle session, and a dropped tunnel is restarted here
const keepers = new Map<string, NodeJS.Timeout>()
function keepTunnelAlive(id: string, cfg: ConnConfig): void {
  if (!cfg.ssm?.enabled) return
  const t = setInterval(() => {
    // run() reconnects a lost MySQL connection itself; ClickHouse has no such step
    if (ch.has(id)) ch.query(id, 'SELECT 1').catch(() => reconnect(id).catch(() => {}))
    else run(id, 'SELECT 1').catch(() => {})
  }, ssm.timing.keepAlive)
  t.unref()
  keepers.set(id, t)
}

export function closeSession(id: string): void {
  clearInterval(keepers.get(id))
  keepers.delete(id)
  if (ch.has(id)) return ch.closeSession(id)
  const s = sessions.get(id)
  if (s) destroy(s.conn)
  sessions.delete(id)
}

export function closeAll(): void {
  ch.closeAll()
  for (const id of [...sessions.keys()]) closeSession(id)
  ssm.killAll()
}

export function session(id: string): Session {
  if (ch.has(id)) throw new Error('This feature is not available for ClickHouse connections.')
  const s = sessions.get(id)
  if (!s) throw new Error('Not connected')
  return s
}

const LOST = new Set([
  'PROTOCOL_CONNECTION_LOST',
  'ECONNRESET',
  'EPIPE',
  'ER_CMD_CONNECTION_CLOSED'
])

/** Opens a fresh connection for the session, in the database that was selected. */
export async function reconnect(id: string): Promise<void> {
  if (ch.has(id)) return ch.reconnect(id, sshForClickHouse)
  const s = session(id)
  destroy(s.conn)
  s.conn = await connect({ ...s.cfg, database: s.cfg.database })
  s.lastUsed = Date.now()
}

/** Runs `sql` on the session; on a dropped connection reconnects once (keeping the current DB) and reports it. */
export async function run(
  id: string,
  sql: string,
  rowsAsArray = true,
  cap = false
): Promise<[unknown, unknown]> {
  const s = session(id)
  // MySQL drops the connection on a statement over max_allowed_packet and the client then waits forever
  const size = Buffer.byteLength(sql)
  if (s.maxPacket && size + 5 > s.maxPacket)
    throw new Error(
      `Error Code: 1153
Got a packet bigger than 'max_allowed_packet' bytes (statement is ${(size / 1048576).toFixed(1)} MB, limit ${(s.maxPacket / 1048576).toFixed(0)} MB).
Split it into smaller statements, or raise max_allowed_packet on the server.`
    )
  // a connection idle for a while may have been dropped by the server or a firewall: check it before
  // sending, so the statement is not lost and the user does not have to run it twice
  if (Date.now() - (s.lastUsed ?? 0) > 20000) {
    const alive = await Promise.race([
      s.conn.ping().then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 5000))
    ]).catch(() => false)
    if (!alive) await reconnect(id)
  }
  s.lastUsed = Date.now()
  try {
    if (cap) return await capped(id, s, sql)
    return (await s.conn.query({ sql, rowsAsArray })) as [unknown, unknown]
  } catch (e) {
    const code = (e as { code?: string }).code ?? ''
    if (!LOST.has(code) && !(e as Error).message?.includes('closed state')) throw mysqlError(e)
    await reconnect(id)
    // the statement may or may not have run, so it is not retried automatically
    throw new Error('Connection was lost and has been re-established. Run the query again.', {
      cause: e
    })
  }
}

function toCell(v: unknown): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'bigint') return v.toString()
  if (Buffer.isBuffer(v)) {
    return v.length <= 256 ? '0x' + v.toString('hex').toUpperCase() : `(Binary/Image) ${v.length} B`
  }
  return JSON.stringify(v)
}

function rowsResult(rows: unknown[][], fields: FieldPacket[]): ResultSet {
  return {
    kind: 'rows',
    columns: fields.map((f) => ({
      name: f.name,
      type: f.columnType ?? f.type ?? 0,
      table: f.table,
      orgTable: f.orgTable,
      orgName: (f as FieldPacket & { orgName?: string }).orgName ?? f.name,
      db: f.db ?? ''
    })),
    rows: rows.map((r) => r.map(toCell))
  }
}

function okResult(h: ResultSetHeader): OkResult {
  return {
    kind: 'ok',
    affectedRows: h.affectedRows,
    insertId: Number(h.insertId),
    warningStatus: h.warningStatus,
    info: h.info
  }
}

/** A SELECT is read only up to this much, so a huge table cannot exhaust memory or break the reply to the window. */
export const resultCap = { rows: 1000000, chars: 250000000 }
const truncated = new WeakSet<object>()
const SELECTISH = /^\s*\(?\s*(select|with|show|describe|desc|explain|table)\b/i
const COMMENTS = /\/\*[\s\S]*?\*\/|(?:--[ \t]|#)[^\n]*/g

/** Runs one row-returning statement, keeping the first resultCap rows; the server is told to stop sending the rest. */
function capped(id: string, s: Session, sql: string): Promise<[unknown, unknown]> {
  return new Promise((resolve, reject) => {
    const q = (
      s.conn as unknown as { connection: { query(o: object): NodeJS.EventEmitter } }
    ).connection.query({ sql, rowsAsArray: true })
    const rows: unknown[][] = []
    let fields: unknown
    let ok: unknown
    let chars = 0
    let over = false
    let killing: Promise<unknown> = Promise.resolve()
    // the answer waits for the KILL to be handled: a late one must not hit the next statement of this connection
    const done = (): void => {
      if (over) truncated.add(rows)
      void killing.then(() => resolve([ok ?? rows, fields]))
    }
    q.on('fields', (f) => (fields = f))
    q.on('result', (row: unknown) => {
      if (!Array.isArray(row)) return void (ok = row) // an OK packet: SELECT … INTO, WITH … UPDATE
      if (over) return
      rows.push(row)
      for (const c of row) chars += typeof c === 'string' ? c.length : 8
      if (rows.length >= resultCap.rows || chars >= resultCap.chars) {
        over = true
        killing = cancel(id).catch(() => {}) // the rest of the rows would only be thrown away
      }
    })
    // the KILL ends the statement with "query execution was interrupted": that is the expected end here
    q.on('error', (e) => (over ? done() : reject(e)))
    q.on('end', done)
  })
}

/** Normalises mysql2's three result shapes (rows, OK header, CALL's mixed array) into a flat list. */
export function normalize(result: unknown, fields: unknown): (ResultSet | OkResult)[] {
  if (!Array.isArray(result)) return [okResult(result as ResultSetHeader)]
  const f = fields as (FieldPacket | FieldPacket[] | undefined)[]
  const multi = f.length > 0 && (Array.isArray(f[0]) || f[0] === undefined)
  if (!multi) return [rowsResult(result as unknown[][], f as FieldPacket[])]
  return result.map((r, i) =>
    Array.isArray(r)
      ? rowsResult(r as unknown[][], f[i] as FieldPacket[])
      : okResult(r as ResultSetHeader)
  )
}

export async function query(id: string, sql: string): Promise<QueryResponse> {
  if (ch.has(id)) return ch.query(id, sql)
  const start = performance.now()
  const [result, fields] = await run(id, sql, true, SELECTISH.test(sql.replace(COMMENTS, ' ')))
  const ms = performance.now() - start
  const s = session(id)
  if (/^\s*use\s/i.test(sql)) s.cfg.database = await scalar(s.conn, 'SELECT DATABASE()')
  const results = normalize(result, fields)
  if (truncated.has(result as object) && results[0]?.kind === 'rows')
    results[0].truncated = results[0].rows.length
  return { results, ms, database: s.cfg.database }
}

/** Stops the running statement from a second connection, like SQLyog's "Stop" button. */
export async function cancel(id: string): Promise<void> {
  if (ch.has(id)) return ch.cancel(id)
  const s = session(id)
  const killer = await connect({ ...s.cfg, initCommands: '' })
  try {
    await killer.query(`KILL QUERY ${Number(s.conn.threadId)}`)
  } finally {
    destroy(killer)
  }
}

export async function useDatabase(id: string, db: string): Promise<void> {
  if (ch.has(id)) return ch.useDatabase(id, db)
  await run(id, `USE ${mysql.escapeId(db)}`)
  session(id).cfg.database = db
}

export async function column(id: string, sql: string, values: string[] = []): Promise<string[]> {
  const [rows] = await run(id, mysql.format(sql, values))
  return (rows as Cell[][]).map((r) => String(r[0]))
}

export function databases(id: string): Promise<string[]> {
  if (ch.has(id)) return ch.databases(id)
  return column(id, 'SHOW DATABASES')
}

const inflight = new Map<string, Promise<unknown>>()
/** identical metadata requests that overlap (object tree + autocomplete) share one run on the connection */
function shared<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let p = inflight.get(key) as Promise<T> | undefined
  if (!p) {
    p = fn().finally(() => inflight.delete(key))
    inflight.set(key, p)
  }
  return p
}

/** Tables and views only: one fast query, so the tree can fill before routines, triggers and events are read. */
export function tables(id: string, db: string): Promise<DbTables> {
  if (ch.has(id)) return ch.objects(id, db)
  return shared(`t\0${id}\0${db}`, async () => {
    const [rows] = await run(id, `SHOW FULL TABLES FROM ${mysql.escapeId(db)}`)
    const t = rows as string[][]
    return {
      tables: t.filter((x) => x[1] !== 'VIEW').map((x) => x[0]),
      views: t.filter((x) => x[1] === 'VIEW').map((x) => x[0])
    }
  })
}

export function objects(id: string, db: string): Promise<DbObjects> {
  if (ch.has(id)) return ch.objects(id, db)
  return shared(`o\0${id}\0${db}`, () => loadObjects(id, db))
}

async function loadObjects(id: string, db: string): Promise<DbObjects> {
  const { tables: tbl, views } = await tables(id, db)
  // routines, triggers and events in one statement: every extra query costs a network round trip
  const [rows] = await run(
    id,
    mysql.format(
      `SELECT 'P' AS k, ROUTINE_NAME AS n FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = 'PROCEDURE'
       UNION ALL SELECT 'F', ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = 'FUNCTION'
       UNION ALL SELECT 'T', TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?
       UNION ALL SELECT 'E', EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?
       ORDER BY 1, 2`,
      [db, db, db, db]
    )
  )
  const of = (k: string): string[] =>
    (rows as string[][]).filter((x) => x[0] === k).map((x) => x[1])
  return {
    tables: tbl,
    views,
    procedures: of('P'),
    functions: of('F'),
    triggers: of('T'),
    events: of('E')
  }
}

export async function columns(id: string, db: string, table: string): Promise<ColumnInfo[]> {
  if (ch.has(id)) return ch.columns(id, db, table)
  const [rows] = await run(
    id,
    `SHOW FULL COLUMNS FROM ${mysql.escapeId(table)} FROM ${mysql.escapeId(db)}`,
    false
  )
  return (rows as Record<string, string | null>[]).map((r) => ({
    name: r.Field!,
    type: r.Type!,
    nullable: r.Null === 'YES',
    key: r.Key ?? '',
    default: r.Default,
    extra: r.Extra ?? ''
  }))
}

export async function indexes(id: string, db: string, table: string): Promise<IndexInfo[]> {
  if (ch.has(id)) return ch.indexes(id, db, table)
  const [rows] = await run(
    id,
    `SHOW INDEX FROM ${mysql.escapeId(table)} FROM ${mysql.escapeId(db)}`,
    false
  )
  const byName = new Map<string, IndexInfo>()
  for (const r of rows as Record<string, string | number>[]) {
    const name = String(r.Key_name)
    const idx = byName.get(name) ?? { name, unique: Number(r.Non_unique) === 0, columns: [] }
    idx.columns.push(String(r.Column_name ?? r.Expression))
    byName.set(name, idx)
  }
  return [...byName.values()]
}

/** table -> column names, for editor autocomplete */
export async function allColumns(id: string, db: string): Promise<Record<string, string[]>> {
  if (ch.has(id)) return ch.allColumns(id, db)
  const [rows] = await run(
    id,
    mysql.format(
      'SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION',
      [db]
    )
  )
  const out: Record<string, string[]> = {}
  for (const [t, c] of rows as string[][]) (out[t] ??= []).push(c)
  return out
}

// `where` is the user's own filter text (SQLyog's Table Data filter), run on their own connection
const whereClause = (where: string): string => (where.trim() ? ` WHERE ${where}` : '')

export async function tableData(
  id: string,
  db: string,
  table: string,
  offset: number,
  limit: number,
  where = '',
  orderBy?: { col: string; dir: 'ASC' | 'DESC' }
): Promise<QueryResponse> {
  if (ch.has(id)) return ch.tableData(id, db, table, offset, limit, where, orderBy)
  const order = orderBy
    ? ` ORDER BY ${q(orderBy.col)} ${orderBy.dir === 'DESC' ? 'DESC' : 'ASC'}`
    : ''
  const sql = `SELECT * FROM ${q(db)}.${q(table)}${whereClause(where)}${order} LIMIT ${Math.max(0, Math.floor(offset))}, ${Math.max(1, Math.floor(limit))}`
  return query(id, sql)
}

export async function tableCount(
  id: string,
  db: string,
  table: string,
  where = ''
): Promise<number> {
  if (ch.has(id)) return ch.tableCount(id, db, table, where)
  const [rows] = await run(id, `SELECT COUNT(*) FROM ${q(db)}.${q(table)}${whereClause(where)}`)
  return Number((rows as Cell[][])[0][0])
}

/** SQL literal for a grid value. */
function lit(v: EditValue, noBackslash = false): string {
  if (v === null) return 'NULL'
  // with NO_BACKSLASH_ESCAPES the server reads backslashes literally and only '' escapes a quote
  if (typeof v === 'string' && noBackslash) return "'" + v.replace(/'/g, "''") + "'"
  if (typeof v !== 'object') return mysql.escape(v)
  if ('default' in v) return 'DEFAULT'
  const hex = 'hex' in v ? v.hex : Buffer.from(v.base64, 'base64').toString('hex')
  if (!/^[0-9a-f]*$/i.test(hex)) throw new Error('Invalid binary value')
  return hex ? `X'${hex}'` : "''"
}

function whereSql(key: RowKey, nb = false): string {
  const parts = Object.entries(key.where).map(([c, v]) =>
    v === null ? `${q(c)} IS NULL` : `${q(c)} = ${lit(v, nb)}`
  )
  if (!parts.length) throw new Error('This row cannot be identified (no comparable columns).')
  return ` WHERE ${parts.join(' AND ')}${key.limit1 ? ' LIMIT 1' : ''}`
}

/** One grid change -> one INSERT / UPDATE / DELETE. */
export function changeSql(db: string, table: string, c: RowChange, nb = false): string {
  const t = `${q(db)}.${q(table)}`
  if (c.type === 'insert') {
    const cols = Object.keys(c.values)
    if (!cols.length) return `INSERT INTO ${t} () VALUES ()`
    const values = cols.map((k) => lit(c.values[k], nb))
    return `INSERT INTO ${t} (${cols.map((k) => q(k)).join(', ')}) VALUES (${values.join(', ')})`
  }
  if (c.type === 'update') {
    const set = Object.entries(c.set).map(([k, v]) => `${q(k)} = ${lit(v, nb)}`)
    return `UPDATE ${t} SET ${set.join(', ')}${whereSql(c.key, nb)}`
  }
  return `DELETE FROM ${t}${whereSql(c.key, nb)}`
}

/** Saves grid edits one statement at a time; stops at the first error and reports how far it got. */
export async function applyChanges(
  id: string,
  db: string,
  table: string,
  changes: RowChange[]
): Promise<ApplyResult> {
  const statements: string[] = []
  // a connection set to NO_BACKSLASH_ESCAPES reads backslashes literally, so literals are built differently
  const nb = /NO_BACKSLASH_ESCAPES/.test(
    String(((await run(id, 'SELECT @@SESSION.sql_mode'))[0] as Cell[][])[0][0])
  )
  for (const [i, c] of changes.entries()) {
    try {
      statements.push(changeSql(db, table, c, nb))
      const [res] = await run(id, statements[i])
      if (c.type !== 'insert' && (res as ResultSetHeader).affectedRows === 0)
        throw new Error('Row not found: it may have been changed or deleted by someone else.')
    } catch (e) {
      return { applied: i, error: (e as Error).message, statements }
    }
  }
  return { applied: changes.length, error: '', statements }
}

/** Full value of one cell as base64 (the grid only carries short binary values). */
export async function fetchCell(
  id: string,
  db: string,
  table: string,
  col: string,
  key: RowKey
): Promise<string | null> {
  const where = whereSql({ ...key, limit1: true })
  const [rows] = await run(id, `SELECT ${q(col)} FROM ${q(db)}.${q(table)}${where}`)
  const v = (rows as unknown[][])[0]?.[0]
  if (v === null || v === undefined) return null
  const buf = Buffer.isBuffer(v) ? v : Buffer.from(typeof v === 'string' ? v : JSON.stringify(v))
  return buf.toString('base64')
}

const IDENT = '`(?:[^`]|``)+`'
const unquote = (s: string): string => s.slice(1, -1).replace(/``/g, '`')
const COLUMN_LINE = new RegExp(`^\\s*(${IDENT})\\s`)

/**
 * Builds the CREATE TABLE for SQLyog's "Duplicate Table Structure/Data" from SHOW CREATE TABLE output,
 * keeping only the chosen columns and (optionally) indexes. Foreign keys are added afterwards by
 * duplicateForeignKeys (their names must be unique in the schema); CHECK constraints lose their names for the same reason.
 */
export function duplicateDdl(ddl: string, db: string, o: DuplicateOptions): string {
  const lines = ddl.split('\n')
  const close = lines.findIndex((l, i) => i > 0 && l.startsWith(')'))
  const body = lines.slice(1, close).map((l) => l.replace(/,\s*$/, ''))
  const tail = lines
    .slice(close)
    .join('\n')
    .replace(/\s+AUTO_INCREMENT=\d+/i, '')
  const colOf = (l: string): string | undefined => {
    const m = COLUMN_LINE.exec(l)
    return m ? unquote(m[1]) : undefined
  }
  const allCols = body.map(colOf).filter((c): c is string => c !== undefined)
  const keep = new Set(o.columns.length ? o.columns : allCols)
  const allKept = allCols.every((c) => keep.has(c))
  // columns an index line refers to; the index's own name comes before the parenthesis
  const indexCols = (l: string): string[] =>
    [...l.slice(l.indexOf('(')).matchAll(new RegExp(IDENT, 'g'))].map((m) => unquote(m[0]))
  const cols: string[] = []
  const keys: string[] = []
  for (const l of body) {
    const name = colOf(l)
    if (name !== undefined) {
      if (keep.has(name)) cols.push(l)
    } else if (/^\s*CONSTRAINT\b.*\bFOREIGN KEY\b/i.test(l)) {
      continue
    } else if (/^\s*(CONSTRAINT\s+\S+\s+)?CHECK\b/i.test(l)) {
      if (allKept) keys.push(l.replace(/^(\s*)CONSTRAINT\s+\S+\s+/i, '$1'))
    } else if (o.indexes && indexCols(l).every((c) => keep.has(c))) {
      keys.push(l)
    }
  }
  if (!cols.length) throw new Error('Select at least one column.')
  // AUTO_INCREMENT needs an index that starts with the column
  const fixed = cols.map((l) => {
    const indexed = keys.some((k) => !/\bCHECK\b/i.test(k) && indexCols(k)[0] === colOf(l))
    return indexed ? l : l.replace(/\s+AUTO_INCREMENT\b/i, '')
  })
  return [`CREATE TABLE ${q(db)}.${q(o.newName)} (`, [...fixed, ...keys].join(',\n'), tail].join(
    '\n'
  )
}

const NAME = `(?:${IDENT}|\\w+)`
const TRIGGER_HEAD = new RegExp(
  `^CREATE\\s+(?:DEFINER\\s*=\\s*\\S+\\s+)?TRIGGER\\s+(?:${NAME}\\.)?${NAME}` +
    `(\\s+(?:BEFORE|AFTER)\\s+(?:INSERT|UPDATE|DELETE)\\s+ON\\s+)(?:${NAME}\\.)?${NAME}`,
  'i'
)

/** Re-targets a CREATE TRIGGER at another table, dropping DEFINER so it is created as the current user. */
export function copyTriggerSql(sql: string, db: string, trigger: string, table: string): string {
  if (!TRIGGER_HEAD.test(sql)) throw new Error('Could not parse trigger: ' + sql.slice(0, 100))
  return sql.replace(
    TRIGGER_HEAD,
    (_m, timing) => `CREATE TRIGGER ${q(db)}.${q(trigger)}${timing}${q(db)}.${q(table)}`
  )
}

/** SQLyog's Duplicate Table: structure (chosen columns, indexes), optionally data and triggers. */
export async function duplicateTable(
  id: string,
  db: string,
  table: string,
  o: DuplicateOptions
): Promise<string[]> {
  if (!o.newName.trim()) throw new Error('Enter a name for the new table.')
  const [rows] = await run(id, `SHOW CREATE TABLE ${q(db)}.${q(table)}`)
  const ddl = String((rows as Cell[][])[0][1])
  const done: string[] = []
  const exec = async (sql: string): Promise<void> => {
    await run(id, sql)
    done.push(sql)
  }
  await exec(duplicateDdl(ddl, db, o))
  if (o.data) {
    // generated columns compute their own values and cannot be inserted into
    const generated = new Set(
      ddl
        .split('\n')
        .filter((l) => /\bGENERATED\s+ALWAYS\b/i.test(l))
        .map((l) => unquote(COLUMN_LINE.exec(l)![1]))
    )
    const names = o.columns.length ? o.columns : (await columns(id, db, table)).map((c) => c.name)
    const cols = names
      .filter((c) => !generated.has(c))
      .map((c) => q(c))
      .join(', ')
    await exec(
      `INSERT INTO ${q(db)}.${q(o.newName)} (${cols}) SELECT ${cols} FROM ${q(db)}.${q(table)}`
    )
  }
  if (o.foreignKeys) {
    // after the data, so the copy is never checked row by row (and a key that refers to the table itself works)
    for (const sql of duplicateForeignKeys(ddl, db, table, o.newName, o.columns)) {
      try {
        await exec(sql)
      } catch (e) {
        throw new Error(`The table was copied, but a foreign key could not be added: ${(e as Error).message}`, { cause: e })
      }
    }
  }
  if (o.triggers) {
    const names = await column(
      id,
      'SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = ? AND EVENT_OBJECT_TABLE = ? ORDER BY ACTION_ORDER',
      [db, table]
    )
    for (const name of names) {
      const [tr] = await run(id, `SHOW CREATE TRIGGER ${q(db)}.${q(name)}`, false)
      const original = String((tr as Record<string, string>[])[0]['SQL Original Statement'])
      await exec(copyTriggerSql(original, db, `${name}_${o.newName}`.slice(0, 64), o.newName))
    }
  }
  return done
}
