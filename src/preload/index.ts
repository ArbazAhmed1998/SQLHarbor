import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  ApplyResult,
  ColumnInfo,
  ConnConfig,
  DbObjects,
  DbTables,
  DuplicateOptions,
  IndexInfo,
  QueryResponse,
  RowChange,
  RowKey,
  SessionInfo,
  ChNames
} from '../shared/types'
import type { TableDef } from '../shared/ddl'
import type { ExportOptions } from '../shared/exportFormat'
import type {
  CsvImportOptions,
  DumpOptions,
  ObjectKind,
  ScriptResult,
  ServerLists
} from '../main/tools'
import type { UserDef } from '../shared/users'

// Strip Electron's "Error invoking remote method 'x': Error: " prefix so the UI shows the MySQL message.
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return await ipcRenderer.invoke(channel, ...args)
  } catch (e) {
    throw new Error(
      String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      { cause: e }
    )
  }
}

/** the small JSON documents in the user data folder; query history has one file per connection */
type SettingsName = 'preferences' | 'favorites' | 'session' | `history-${string}`

const api = {
  listConnections: () => call<ConnConfig[]>('conn:list'),
  saveConnections: (conns: ConnConfig[]) => call<void>('conn:save', conns),
  testConnection: (cfg: ConnConfig) => call<SessionInfo>('conn:test', cfg),
  openSession: (cfg: ConnConfig) => call<SessionInfo>('conn:open', cfg),
  reconnect: (id: string) => call<void>('conn:reconnect', id),
  closeSession: (id: string) => call<void>('conn:close', id),
  query: (id: string, sql: string) => call<QueryResponse>('db:query', id, sql),
  cancel: (id: string) => call<void>('db:cancel', id),
  useDatabase: (id: string, name: string) => call<void>('db:use', id, name),
  tableData: (
    id: string,
    db: string,
    table: string,
    offset: number,
    limit: number,
    where = '',
    orderBy?: { col: string; dir: 'ASC' | 'DESC' }
  ) => call<QueryResponse>('db:tableData', id, db, table, offset, limit, where, orderBy),
  tableCount: (id: string, db: string, table: string, where = '') =>
    call<number>('db:tableCount', id, db, table, where),
  applyChanges: (id: string, db: string, table: string, changes: RowChange[]) =>
    call<ApplyResult>('db:applyChanges', id, db, table, changes),
  fetchCell: (id: string, db: string, table: string, col: string, key: RowKey) =>
    call<string | null>('db:fetchCell', id, db, table, col, key),
  duplicateTable: (id: string, db: string, table: string, o: DuplicateOptions) =>
    call<string[]>('db:duplicateTable', id, db, table, o),
  databases: (id: string) => call<string[]>('meta:databases', id),
  objects: (id: string, db: string) => call<DbObjects>('meta:objects', id, db),
  tables: (id: string, db: string) => call<DbTables>('meta:tables', id, db),
  columns: (id: string, db: string, table: string) =>
    call<ColumnInfo[]>('meta:columns', id, db, table),
  indexes: (id: string, db: string, table: string) =>
    call<IndexInfo[]>('meta:indexes', id, db, table),
  chNames: (id: string) => call<ChNames | null>('meta:chNames', id),
  allColumns: (id: string, db: string) => call<Record<string, string[]>>('meta:allColumns', id, db),
  tableDef: (id: string, db: string, table: string) =>
    call<TableDef>('tools:tableDef', id, db, table),
  serverLists: (id: string) => call<ServerLists>('tools:serverLists', id),
  objectDdl: (id: string, kind: ObjectKind, db: string, name: string) =>
    call<string>('tools:objectDdl', id, kind, db, name),
  describeQuery: (id: string, sql: string) =>
    call<{ columns: string[]; table: { db: string; name: string } | null }>(
      'tools:describe',
      id,
      sql
    ),
  exportQuery: (id: string, sql: string, o: ExportOptions, file: string) =>
    call<number>('tools:export', id, sql, o, file),
  dump: (id: string, db: string, o: DumpOptions, file: string) =>
    call<void>('tools:dump', id, db, o, file),
  runScript: (id: string, file: string, abortOnError: boolean) =>
    call<ScriptResult>('tools:runScript', id, file, abortOnError),
  schemaHtml: (id: string, db: string, file: string) =>
    call<void>('tools:schemaHtml', id, db, file),
  /** subscribe to progress text of long jobs; returns the unsubscribe function */
  onProgress: (cb: (text: string) => void) => {
    const h = (_: unknown, text: string): void => cb(text)
    ipcRenderer.on('progress', h)
    return () => void ipcRenderer.removeListener('progress', h)
  },
  importCsv: (id: string, db: string, table: string, file: string, o: CsvImportOptions) =>
    call<number>('tools:importCsv', id, db, table, file, o),
  copyDatabase: (srcId: string, srcDb: string, dstId: string, dstDb: string, o: DumpOptions) =>
    call<ScriptResult>('tools:copyDb', srcId, srcDb, dstId, dstDb, o),
  listUsers: (id: string) => call<{ user: string; host: string }[]>('tools:listUsers', id),
  userDef: (id: string, user: string, host: string) =>
    call<UserDef>('tools:userDef', id, user, host),
  loadSettings: <T>(name: SettingsName) =>
    call<T | null>('settings:load', name),
  saveSettings: (name: SettingsName, value: unknown) =>
    call<void>('settings:save', name, value),
  saveSettingsSync: (name: SettingsName, value: unknown): void =>
    void ipcRenderer.sendSync('settings:saveSync', name, value),
  readText: (file: string) => call<string>('file:readText', file),
  writeText: (file: string, text: string) => call<void>('file:writeText', file, text),
  fileSize: (file: string) => call<number>('file:size', file),
  openAny: (title: string, ext: string) => call<string>('dialog:openAny', title, ext),
  /** path of a file dropped on the window (File.path no longer exists in Electron) */
  pathForFile: (f: File): string => webUtils.getPathForFile(f),
  saveAs: (defaultPath: string, ext: string) => call<string>('dialog:saveAs', defaultPath, ext),
  openSql: () => call<string>('dialog:openSql'),
  openPath: (file: string) => call<string>('shell:open', file),
  openFile: (title: string) => call<string>('dialog:openFile', title),
  readFile: () => call<string | null>('dialog:readFile'),
  saveFile: (base64: string) => call<boolean>('dialog:saveFile', base64),
  logError: (message: string): void => ipcRenderer.send('log:error', message),
  appInfo: () =>
    call<{ version: string; electron: string; chrome: string; node: string; logs: string }>(
      'app:info'
    ),
  openLogs: () => call<string>('app:openLogs')
}

// Files the user drops on the window become readable. This runs here (not in the page) and only for real
// user drops, so a script in the page cannot grant itself access to a file.
window.addEventListener(
  'drop',
  (e) => {
    if (!e.isTrusted) return
    const paths = [...(e.dataTransfer?.files ?? [])]
      .map((f) => webUtils.getPathForFile(f))
      .filter(Boolean)
    if (paths.length) ipcRenderer.send('file:grant', paths)
  },
  true
)

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
