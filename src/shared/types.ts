export interface SslOptions {
  enabled: boolean
  ca: string
  cert: string
  key: string
  cipher: string
  /** reject servers whose certificate does not validate against the CA */
  verify: boolean
}

export interface SshOptions {
  enabled: boolean
  host: string
  port: number
  user: string
  /** 'password' or private key file */
  auth: 'password' | 'key'
  password: string
  privateKey: string
  passphrase: string
}

export const DEFAULT_SSH: SshOptions = {
  enabled: false,
  host: '',
  port: 22,
  user: '',
  auth: 'password',
  password: '',
  privateKey: '',
  passphrase: ''
}

/** AWS Systems Manager port-forward through an EC2 instance (needs the AWS CLI and Session Manager plugin) */
export interface SsmOptions {
  enabled: boolean
  /** the EC2 instance: its id (i-0abc…) or its Name tag */
  instance: string
  /** AWS CLI profile ('' = the default one) */
  profile: string
  region: string
}

export const DEFAULT_SSM: SsmOptions = { enabled: false, instance: '', profile: '', region: '' }

export interface ConnConfig {
  id: string
  /** the kind of server; connections saved before ClickHouse existed are MySQL */
  kind?: 'mysql' | 'clickhouse'
  name: string
  color: string
  host: string
  port: number
  user: string
  password: string
  savePassword: boolean
  database: string
  compress: boolean
  /** production: confirm DROP / TRUNCATE and UPDATE / DELETE without WHERE */
  protect?: boolean
  connectTimeout: number
  initCommands: string
  ssl: SslOptions
  ssh: SshOptions
  /** takes the place of SSH when enabled; the host/port above are then as seen from the instance */
  ssm?: SsmOptions
  /** SQL mode set on every session of this connection ('' = the server's) */
  sqlMode?: string
  /** comma separated databases to show in the Object Browser ('' = all) */
  dbFilter?: string
  /** TCP keep-alive in seconds (0 = off), for tunnels and firewalls that drop idle connections */
  keepAlive?: number
}

export interface SessionInfo {
  sessionId: string
  serverVersion: string
  sslCipher: string
  database: string
}

export interface Column {
  name: string
  type: number
  table: string
  orgTable: string
  /** real column name (name may be an alias) */
  orgName: string
  db: string
}

export type Cell = string | number | null

export interface ResultSet {
  kind: 'rows'
  columns: Column[]
  rows: Cell[][]
  /** the statement has more rows than this: reading stopped here to keep the app responsive */
  truncated?: number
}

export interface OkResult {
  kind: 'ok'
  affectedRows: number
  insertId: number
  warningStatus: number
  info: string
}

export interface QueryResponse {
  results: (ResultSet | OkResult)[]
  ms: number
  database: string
}

/** What a ClickHouse server says it supports: the lists behind its autocomplete. */
export interface ChNames {
  keywords: string[]
  /** function name -> first line of its syntax */
  functions: Record<string, string>
  types: string[]
  engines: string[]
  formats: string[]
  settings: string[]
}

export interface DbObjects {
  tables: string[]
  views: string[]
  procedures: string[]
  functions: string[]
  triggers: string[]
  events: string[]
}

/** the quick first answer for a database: tables and views (a full DbObjects when the driver has no cheaper query) */
export type DbTables = Pick<DbObjects, 'tables' | 'views'> & Partial<DbObjects>

export interface ColumnInfo {
  name: string
  type: string
  nullable: boolean
  key: string
  default: string | null
  extra: string
}

export interface IndexInfo {
  name: string
  unique: boolean
  columns: string[]
}

/** A value written by the grid: text, NULL, the column DEFAULT, or raw bytes. */
export type EditValue =
  string | number | null | { default: true } | { hex: string } | { base64: string }

/** Identifies one row: column -> original value. `limit1` is set when there is no unique key. */
export interface RowKey {
  where: Record<string, EditValue>
  limit1: boolean
}

export type RowChange =
  | { type: 'insert'; values: Record<string, EditValue> }
  | { type: 'update'; key: RowKey; set: Record<string, EditValue> }
  | { type: 'delete'; key: RowKey }

export interface ApplyResult {
  /** how many changes were applied before an error (all of them if `error` is empty) */
  applied: number
  error: string
  statements: string[]
}

export interface DuplicateOptions {
  newName: string
  /** columns to copy; all when empty */
  columns: string[]
  indexes: boolean
  /** give the copy the foreign keys of the original (added after the data is copied) */
  foreignKeys?: boolean
  triggers: boolean
  data: boolean
}
