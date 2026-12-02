// ClickHouse connections: the HTTP(S) interface through the official client. A session here has nothing
// to do with the MySQL ones in db.ts; index.ts picks the module by `has(sessionId)`.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { ClickHouseLogLevel, createClient, type ClickHouseClient } from '@clickhouse/client'
import type { Client as SshClient } from 'ssh2'
import { acquire as acquireSsm } from './ssm'
import type {
  Cell,
  ColumnInfo,
  ChNames,
  ConnConfig,
  DbObjects,
  IndexInfo,
  QueryResponse,
  ResultSet,
  SessionInfo
} from '../shared/types'

interface ChSession {
  cfg: ConnConfig
  client: ClickHouseClient
  /** a client for the same server pointed at another database (HTTP has no USE) */
  mk: (database: string) => ClickHouseClient
  database: string
  ssh?: { client: SshClient; server: Server }
  /** lets go of the shared SSM tunnel */
  release?: () => void
  running?: { id: string; ctl: AbortController }
}

/** Opens the SSH client for a connection (db.ts owns that code); injected so this module stands alone. */
export type OpenSsh = (cfg: ConnConfig) => Promise<{ client: SshClient }>

const sessions = new Map<string, ChSession>()
export const has = (id: string): boolean => sessions.has(id)

function session(id: string): ChSession {
  const s = sessions.get(id)
  if (!s) throw new Error('Not connected')
  return s
}

const ident = (s: string): string => '`' + s.replace(/`/g, '``') + '`'
const lit = (s: string): string => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"

/** ClickHouse errors read "Code: 60. DB::Exception: Table x doesn't exist. (UNKNOWN_TABLE)". */
function chError(e: unknown): Error {
  const err = e as { message?: string; code?: string; errors?: { message?: string }[] }
  const msg = err.message || err.errors?.map((x) => x.message).join('; ') || err.code || String(e)
  // the client parses the server's reply: err.code is ClickHouse's own error number
  if (err.code && /^\d+$/.test(err.code) && err.message)
    return new Error(`Error Code: ${err.code}
${err.message.trim()}`)
  const m = /Code:\s*(\d+)\.\s*(?:DB::Exception:\s*)?([\s\S]*)/.exec(msg)
  if (m) return new Error(`Error Code: ${m[1]}\n${m[2].replace(/\s*\(version [^)]*\)\s*$/, '')}`)
  if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT')
    return new Error(
      `Can't connect to the ClickHouse server (${msg}).\nCheck the host and the HTTP port (8123, or 8443 with SSL), and the SSH tunnel if one is used.`
    )
  if (err.code === 'ENOTFOUND') return new Error(`Unknown ClickHouse host (${msg}).`)
  return new Error(msg)
}

/** Local port that forwards to the ClickHouse host through SSH (the HTTP client needs a host:port). */
function localForward(ssh: SshClient, cfg: ConnConfig): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer((sock) => {
      ssh.forwardOut('127.0.0.1', 0, cfg.host, cfg.port, (err, stream) => {
        if (err) return void sock.destroy()
        sock.pipe(stream).pipe(sock)
        const close = (): void => {
          sock.destroy()
          stream.destroy()
        }
        sock.on('error', close).on('close', close)
        stream.on('error', close)
      })
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as { port: number }).port })
    )
  })
}

async function build(cfg: ConnConfig, openSsh: OpenSsh): Promise<ChSession> {
  let host = cfg.host
  let port = cfg.port
  let ssh: ChSession['ssh']
  let release: (() => void) | undefined
  if (cfg.ssm?.enabled) {
    const t = await acquireSsm(cfg)
    release = t.release
    host = '127.0.0.1'
    port = t.port
  } else if (cfg.ssh?.enabled) {
    const { client } = await openSsh(cfg)
    const f = await localForward(client, cfg).catch((e) => {
      client.end()
      throw e
    })
    ssh = { client, server: f.server }
    host = '127.0.0.1'
    port = f.port
  }
  const tls = cfg.ssl.enabled
  const mk = (database: string): ClickHouseClient =>
    createClient({
      url: `${tls ? 'https' : 'http'}://${host}:${port}`,
      username: cfg.user || 'default',
      password: cfg.password,
      database: database || undefined,
      log: { level: ClickHouseLogLevel.OFF },
      // the server drops a connection after some errors: a reused socket would then fail the next request
      keep_alive: { enabled: false },
      // analytical queries run long: an hour, with progress headers so proxies do not cut the connection
      request_timeout: 3600000,
      clickhouse_settings: {
        // 64-bit integers and decimals as strings: JavaScript numbers would round them
        output_format_json_quote_64bit_integers: 1,
        output_format_json_quote_decimals: 1,
        send_progress_in_http_headers: 1,
        http_headers_progress_interval_ms: '110000'
      },
      // a tunnel's host name is 127.0.0.1: the certificate was issued for the real one
      tls:
        tls && cfg.ssl.ca
          ? {
              ca_cert: readFileSync(cfg.ssl.ca),
              ...(cfg.ssl.cert && cfg.ssl.key
                ? { cert: readFileSync(cfg.ssl.cert), key: readFileSync(cfg.ssl.key) }
                : {})
            }
          : undefined
    })
  try {
    return { cfg, client: mk(cfg.database), mk, database: cfg.database, ssh, release }
  } catch (e) {
    release?.()
    throw e
  }
}

async function close(s: ChSession): Promise<void> {
  await s.client.close().catch(() => {})
  s.ssh?.server.close()
  s.ssh?.client.end()
  s.release?.()
}

async function info(s: ChSession, id: string): Promise<SessionInfo> {
  const r = await s.client.query({
    query: 'SELECT version(), currentDatabase()',
    format: 'JSONCompact'
  })
  const [row] = (await r.json<string[]>()).data
  return {
    sessionId: id,
    serverVersion: 'ClickHouse ' + row[0],
    sslCipher: s.cfg.ssl.enabled ? 'TLS (HTTPS)' : '',
    database: s.database || row[1]
  }
}

export async function testConnection(cfg: ConnConfig, openSsh: OpenSsh): Promise<SessionInfo> {
  const s = await build(cfg, openSsh).catch((e) => {
    throw chError(e)
  })
  try {
    return await info(s, '')
  } catch (e) {
    throw chError(e)
  } finally {
    await close(s)
  }
}

export async function openSession(cfg: ConnConfig, openSsh: OpenSsh): Promise<SessionInfo> {
  const s = await build(cfg, openSsh).catch((e) => {
    throw chError(e)
  })
  const id = randomUUID()
  try {
    const i = await info(s, id)
    s.database = i.database
    sessions.set(id, s)
    return i
  } catch (e) {
    await close(s)
    throw chError(e)
  }
}

export function closeSession(id: string): void {
  const s = sessions.get(id)
  sessions.delete(id)
  if (s) void close(s)
}

export async function reconnect(id: string, openSsh: OpenSsh): Promise<void> {
  const s = session(id)
  const fresh = await build({ ...s.cfg, database: s.database }, openSsh).catch((e) => {
    throw chError(e)
  })
  await close(s)
  sessions.set(id, fresh)
}

export async function useDatabase(id: string, db: string): Promise<void> {
  const s = session(id)
  // HTTP has no session state: every request names its database through the client
  const r = await s.client.query({ query: `EXISTS DATABASE ${ident(db)}`, format: 'JSONCompact' })
  if (String((await r.json<unknown[]>()).data[0][0]) !== '1')
    throw new Error(`Error Code: 81\nDatabase ${db} does not exist.`)
  s.database = db
  s.cfg = { ...s.cfg, database: db }
  const old = s.client
  s.client = s.mk(db)
  // requests already running on the old client (the tree loading, a query) must be allowed to finish
  setTimeout(() => void old.close().catch(() => {}), 120000).unref()
}

// ---------- running statements ----------

/** statements that return rows; everything else is run as a command */
const ROWS = /^(select|with|show|describe|desc|explain|exists|values|\()/i
const strip = (sql: string): string =>
  sql
    .replace(/^\s*(?:(?:--|#)[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*/, '')
    .trimEnd()
    .replace(/;+\s*$/, '')

function cell(v: unknown): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  return JSON.stringify(v)
}

function begin(s: ChSession): { id: string; ctl: AbortController } {
  s.running = { id: randomUUID(), ctl: new AbortController() }
  return s.running
}

export async function query(id: string, sql: string): Promise<QueryResponse> {
  const s = session(id)
  const text = strip(sql)
  const start = performance.now()
  const use = /^use\s+`?([^`\s;]+)`?$/i.exec(text)
  if (use) {
    await useDatabase(id, use[1])
    return { results: [okResult(0)], ms: performance.now() - start, database: s.database }
  }
  const run = begin(s)
  try {
    if (ROWS.test(text)) {
      const rs = await s.client.query({
        query: text,
        format: 'JSONCompact',
        query_id: run.id,
        abort_signal: run.ctl.signal
      })
      const j = await rs.json<unknown[]>()
      const set: ResultSet = {
        kind: 'rows',
        columns: (j.meta ?? []).map((m) => ({
          name: m.name,
          type: 253,
          table: '',
          orgTable: '',
          orgName: m.name,
          db: ''
        })),
        rows: (j.data ?? []).map((r) => r.map(cell))
      }
      return { results: [set], ms: performance.now() - start, database: s.database }
    }
    const r = await s.client.command({
      query: text,
      query_id: run.id,
      abort_signal: run.ctl.signal
    })
    const written = Number(
      (r as { summary?: { written_rows?: string } }).summary?.written_rows ?? 0
    )
    return { results: [okResult(written)], ms: performance.now() - start, database: s.database }
  } catch (e) {
    throw chError(e)
  } finally {
    s.running = undefined
  }
}

const okResult = (n: number): QueryResponse['results'][number] => ({
  kind: 'ok',
  affectedRows: n,
  insertId: 0,
  warningStatus: 0,
  info: ''
})

/** Stop: aborts the HTTP request and kills the query on the server. */
export async function cancel(id: string): Promise<void> {
  const s = session(id)
  const run = s.running
  if (!run) return
  run.ctl.abort()
  await s.client
    .command({ query: `KILL QUERY WHERE query_id = ${lit(run.id)} ASYNC` })
    .catch(() => {})
}

/** Every row of a statement, in batches (Export); `onHead` gets the column names first. */
export async function streamRows(
  id: string,
  sql: string,
  onHead: (names: string[]) => void,
  onBatch: (rows: Cell[][]) => Promise<void>
): Promise<number> {
  const s = session(id)
  const run = begin(s)
  try {
    const rs = await s.client.query({
      query: strip(sql),
      format: 'JSONCompactEachRowWithNamesAndTypes',
      query_id: run.id,
      abort_signal: run.ctl.signal
    })
    let line = 0
    let total = 0
    for await (const batch of rs.stream()) {
      const rows: Cell[][] = []
      for (const row of batch) {
        const v = row.json() as unknown[]
        if (line === 0) onHead(v as string[])
        else if (line > 1) rows.push(v.map(cell))
        line++
      }
      total += rows.length
      if (rows.length) await onBatch(rows)
    }
    return total
  } catch (e) {
    throw chError(e)
  } finally {
    s.running = undefined
  }
}

// ---------- browsing ----------

async function rows(id: string, sql: string): Promise<unknown[][]> {
  const s = session(id)
  const rs = await s.client.query({ query: sql, format: 'JSONCompact' })
  return (await rs.json<unknown[]>()).data
}

export async function databases(id: string): Promise<string[]> {
  return (await rows(id, 'SELECT name FROM system.databases ORDER BY name')).map((r) =>
    String(r[0])
  )
}

export async function objects(id: string, db: string): Promise<DbObjects> {
  const t = await rows(
    id,
    `SELECT name, engine FROM system.tables WHERE database = ${lit(db)} ORDER BY name`
  )
  const isView = (e: unknown): boolean => /View$/.test(String(e))
  return {
    tables: t.filter((r) => !isView(r[1])).map((r) => String(r[0])),
    views: t.filter((r) => isView(r[1])).map((r) => String(r[0])),
    procedures: [],
    functions: [],
    triggers: [],
    events: []
  }
}

export async function columns(id: string, db: string, table: string): Promise<ColumnInfo[]> {
  const r = await rows(
    id,
    `SELECT name, type, is_in_primary_key, is_in_sorting_key, default_kind, default_expression
     FROM system.columns WHERE database = ${lit(db)} AND table = ${lit(table)} ORDER BY position`
  )
  return r.map((c) => ({
    name: String(c[0]),
    type: String(c[1]),
    nullable: /^Nullable\(/.test(String(c[1])),
    key: Number(c[2]) ? 'PRI' : '',
    default: c[5] ? String(c[5]) : null,
    extra: [c[4], Number(c[3]) && !Number(c[2]) ? 'sorting key' : ''].filter(Boolean).join(' ')
  }))
}

/** ClickHouse's own indexes: the data-skipping ones; the primary key is shown as PRIMARY. */
export async function indexes(id: string, db: string, table: string): Promise<IndexInfo[]> {
  const pk = (await columns(id, db, table)).filter((c) => c.key === 'PRI').map((c) => c.name)
  const skip = await rows(
    id,
    `SELECT name, expr FROM system.data_skipping_indices WHERE database = ${lit(db)} AND table = ${lit(table)}`
  )
  return [
    ...(pk.length ? [{ name: 'PRIMARY', unique: false, columns: pk }] : []),
    ...skip.map((i) => ({ name: String(i[0]), unique: false, columns: [String(i[1])] }))
  ]
}

export async function allColumns(id: string, db: string): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  for (const [t, c] of await rows(
    id,
    `SELECT table, name FROM system.columns WHERE database = ${lit(db)} ORDER BY table, position`
  ))
    (out[String(t)] ??= []).push(String(c))
  return out
}

export async function tableData(
  id: string,
  db: string,
  table: string,
  offset: number,
  limit: number,
  where = '',
  orderBy?: { col: string; dir: 'ASC' | 'DESC' }
): Promise<QueryResponse> {
  const order = orderBy
    ? ` ORDER BY ${ident(orderBy.col)} ${orderBy.dir === 'DESC' ? 'DESC' : 'ASC'}`
    : ''
  return query(
    id,
    `SELECT * FROM ${ident(db)}.${ident(table)}${where.trim() ? ` WHERE ${where}` : ''}${order} LIMIT ${offset}, ${limit}`
  )
}

export async function tableCount(
  id: string,
  db: string,
  table: string,
  where = ''
): Promise<number> {
  const r = await rows(
    id,
    `SELECT count() FROM ${ident(db)}.${ident(table)}${where.trim() ? ` WHERE ${where}` : ''}`
  )
  return Number(r[0][0])
}

/** Show Create Table / View. */
export async function objectDdl(id: string, db: string, name: string): Promise<string> {
  const r = await rows(id, `SHOW CREATE TABLE ${ident(db)}.${ident(name)}`)
  return String(r[0][0])
}

/** Names of a statement's result columns (Export As → Fields), nothing is run. */
export async function describeQuery(
  id: string,
  sql: string
): Promise<{ columns: string[]; table: { db: string; name: string } | null }> {
  const r = await rows(id, `DESCRIBE (${strip(sql)})`)
  return { columns: r.map((c) => String(c[0])), table: null }
}

/** Keywords, functions (with syntax), types, engines, formats and settings this server knows. */
export async function completionData(id: string): Promise<ChNames> {
  // an older server may lack a system table: that list is simply empty
  const list = (sql: string): Promise<unknown[][]> => rows(id, sql).catch(() => [])
  const [kw, fn, ty, en, fm, st] = await Promise.all([
    list('SELECT keyword FROM system.keywords'),
    list("SELECT name, syntax FROM system.functions WHERE alias_to = '' OR alias_to IS NULL"),
    list('SELECT name FROM system.data_type_families'),
    list('SELECT name FROM system.table_engines'),
    list('SELECT name FROM system.formats'),
    list('SELECT name FROM system.settings')
  ])
  const col = (r: unknown[][]): string[] => r.map((x) => String(x[0]))
  return {
    keywords: col(kw),
    functions: Object.fromEntries(fn.map((f) => [String(f[0]), String(f[1] ?? '').split('\n')[0]])),
    types: col(ty),
    engines: col(en),
    formats: col(fm),
    settings: col(st)
  }
}

export const closeAll = (): void => {
  for (const id of [...sessions.keys()]) closeSession(id)
}
