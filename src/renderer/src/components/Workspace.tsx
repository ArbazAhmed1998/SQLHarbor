import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { ConnConfig, SessionInfo } from '../../../shared/types'
import { q } from '../../../shared/ddl'
import { Icon } from './Icon'
import { completionSource, setClickHouseNames } from '../monaco'
import { LABEL, createTemplate, type RoutineKind } from '../templates'
import { txAfter, type TxState } from '../../../shared/tx'
import { fromStored, HISTORY_MAX, toStored } from '../../../shared/history'
import { ask, askConfirm, tell } from './Ask'
import { ContextMenu, type MenuItem, type MenuState } from './ContextMenu'
import { DuplicateTableDialog } from './DuplicateTableDialog'
import { ObjectTree, type TreeKey, type TreeSel } from './ObjectTree'
import {
  QueryTab,
  type HistoryEntry,
  type QueryTabHandle,
  type RunMode,
  type Scope
} from './QueryTab'
import { Splitter } from './Splitter'
import { confirmDiscard } from './DataGrid'
import {
  BrowserColorDialog,
  CopyDbDialog,
  FlushDialog,
  ImportCsvDialog,
  ServerDialog,
  TemplatesDialog,
  UserManagerDialog,
  type ServerTab,
  type Target
} from './MoreDialogs'
import { getPrefs } from '../prefs'
import { TableDesigner, type DesignerTab } from './TableDesigner'
import {
  BackupDialog,
  DatabaseDialog,
  DiagnosticsDialog,
  ExportDialog,
  ReorderDialog,
  RunScriptDialog
} from './ToolDialogs'

/** Names that need backticks when pasted (the ones a table or column is most likely to be called). */
const RESERVED = new Set(
  'add all alter and as asc between by case check column condition create cross database default delete desc distinct drop else exists explain for foreign from group having if in index inner insert interval into is join key keys left like limit match not null on or order outer primary range references rename replace right row rows select set show table then to union unique update use using values when where with'.split(
    ' '
  )
)

/** Object / tool commands, each bound to its SQLyog shortcut in App. */
export type Action =
  | 'create'
  | 'alter'
  | 'indexes'
  | 'fks'
  | 'createDb'
  | 'reorder'
  | 'diagnostics'
  | 'tplInsert'
  | 'tplUpdate'
  | 'tplDelete'
  | 'tplSelect'
  | 'exportTable'
  | 'exportResult'
  | 'backup'
  | 'script'
  | 'schemaHtml'
  | 'info'
  | 'history'
  | 'open'
  | 'renameTab'
  | 'save'
  | 'saveAs'
  | 'importCsv'
  | 'copyDb'
  | 'copyTables'
  | 'users'
  | 'processlist'
  | 'status'
  | 'variables'
  | 'flush'
  | 'templates'
  | 'filter'
  | 'txBegin'
  | 'txCommit'
  | 'txRollback'
  | 'txSavepoint'
  | 'txRollbackTo'
  | 'txAutocommit'
  | 'txIsolationRU'
  | 'txIsolationRC'
  | 'txIsolationRR'
  | 'txIsolationSer'

export interface WorkspaceHandle {
  run: (m: RunMode) => void
  format: (s: Scope) => void
  edit: (a: 'upper' | 'lower' | 'comment' | 'uncomment') => void
  newQuery: () => void
  closeQuery: () => void
  refresh: () => void
  openTable: () => void
  toggleText: () => void
  togglePane: (n: 1 | 2 | 3) => void
  action: (a: Action) => void
  /** text of the active query tab, for Add To Favorites */
  currentSql: () => string
  insertText: (text: string) => void
  editorAction: (id: string) => void
  /** Ctrl+PgUp / Ctrl+PgDn between query tabs; false when there is only one (then the app switches connection) */
  cycleTab: (d: number) => boolean
  /** opens a .sql file (from Ctrl+O, drag and drop or a session) in a new query tab */
  openFile: (file: string, text: string) => void
  snapshot: () => SessionWorkspace
  hasUnsaved: () => boolean
  /** a transaction is open on this connection (disconnecting would roll it back) */
  hasOpenTransaction: () => boolean
  /** Execute SQL Script with this file already chosen (big files dropped on the window) */
  runScriptFile: (file: string) => void
}

/** What a session keeps per connection. */
export interface SessionWorkspace {
  db: string
  tabs: { title: string; sql: string; file?: string }[]
}

interface Tab {
  id: number
  title: string
  sql?: string
  file?: string
  dirty?: boolean
}

const baseName = (f: string): string => f.split(/[\\/]/).pop() ?? f

interface Props {
  ref: React.Ref<WorkspaceHandle>
  cfg: ConnConfig
  info: SessionInfo
  active: boolean
  /** other open connections, for Copy To Different Host */
  targets: Target[]
  restore?: SessionWorkspace
  /** Change Object Browser Color: the connection's color is updated and saved by the app */
  onColor: (color: string) => void
}

type Dialog =
  | { type: 'designer'; db: string; table: string | null; tab: DesignerTab }
  | { type: 'database'; db: string | null }
  | { type: 'diagnostics'; db: string; table: string }
  | { type: 'reorder'; db: string; table: string }
  | { type: 'export'; sql: string; name: string }
  | { type: 'backup'; db: string; tables?: string[] }
  | { type: 'script'; file?: string }
  | { type: 'dup'; db: string; table: string }
  | { type: 'importCsv'; db: string; table: string }
  | { type: 'copy'; db: string; tables?: string[] }
  | { type: 'users' }
  | { type: 'server'; tab: ServerTab }
  | { type: 'flush' }
  | { type: 'templates' }
  | { type: 'color' }

export function Workspace({
  ref,
  cfg,
  info,
  active,
  targets,
  restore,
  onColor
}: Props): React.JSX.Element {
  const sid = info.sessionId
  const [databases, setDatabases] = useState<string[]>([])
  const [db, setDb] = useState(restore?.db || info.database)
  // the restored database may differ from the one the new connection opened with: make the server agree
  // with what the toolbar shows, or the first query fails with "No database selected"
  useEffect(() => {
    if (db && db !== info.database)
      window.api.useDatabase(sid, db).catch(() => setDb(info.database))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [table, setTable] = useState('')
  const [sel, setSel] = useState<TreeSel | null>(null)
  const [tabs, setTabs] = useState<Tab[]>(() =>
    restore?.tabs.length
      ? restore.tabs.map((t, i) => ({ id: i + 1, title: t.title, sql: t.sql, file: t.file }))
      : [{ id: 1, title: 'Query' }]
  )
  const [activeTab, setActiveTab] = useState(1)
  const [refreshKey, setRefreshKey] = useState(0)
  const [limitRows, setLimitRows] = useState(true)
  const [rowLimit, setRowLimit] = useState(() => getPrefs().rowLimit)
  const [status, setStatus] = useState<{ ms: number; rows: number } | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [treeW, setTreeW] = useState(260)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [dragTab, setDragTab] = useState<number | null>(null)
  const [treeKey, setTreeKey] = useState(0)
  const [editorMenu, setEditorMenu] = useState<MenuState | null>(null)
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [hidden, setHidden] = useState({ tree: false, results: false, editor: false })
  const handles = useRef(new Map<number, QueryTabHandle>())
  const nextId = useRef((restore?.tabs.length ?? 1) + 1)

  const refresh = (): void => setRefreshKey((k) => k + 1)
  // History keeps at most 2,000 characters of a statement (a pasted multi-MB INSERT would otherwise
  // sit in memory for the whole session and make the History tab slow to draw)
  // transaction state, judged from the statements that ran on this connection
  const [tx, setTx] = useState<TxState>({ open: false, autocommit: true })
  const dbRef = useRef(db)
  useEffect(() => {
    dbRef.current = db
  }, [db])
  const addHistory = useCallback((h: HistoryEntry) => {
    if (!h.error) setTx((t) => txAfter(h.sql, t))
    const e = { ...h, db: h.db ?? dbRef.current }
    setHistory((hs) =>
      [
        ...hs,
        e.sql.length > 2000
          ? { ...e, sql: `${e.sql.slice(0, 2000)} /* … ${e.sql.length - 2000} more characters */` }
          : e
      ].slice(-HISTORY_MAX)
    )
  }, [])

  // History is kept on disk per connection (a Preferences switch turns it off). Nothing is written
  // until the saved file has been read, so a slow start can never overwrite it with an empty list.
  const historyName = `history-${cfg.id}` as const
  const historyLoaded = useRef(false)
  const historyRef = useRef(history)
  useEffect(() => {
    historyRef.current = history
  }, [history])
  useEffect(() => {
    if (!getPrefs().saveHistory) {
      historyLoaded.current = true
      return
    }
    window.api
      .loadSettings<unknown>(historyName)
      .then((raw) => setHistory((hs) => [...fromStored(raw), ...hs].slice(-HISTORY_MAX)))
      .catch(() => {})
      .finally(() => (historyLoaded.current = true))
  }, [historyName])
  useEffect(() => {
    if (!historyLoaded.current || !getPrefs().saveHistory) return
    const t = setTimeout(() => window.api.saveSettings(historyName, toStored(history)).catch(() => {}), 1500)
    return () => clearTimeout(t)
  }, [history, historyName])
  useEffect(() => {
    // on closing the window or the connection the pending save is written straight away
    const flush = (): void => {
      if (historyLoaded.current && getPrefs().saveHistory)
        window.api.saveSettingsSync(historyName, toStored(historyRef.current))
    }
    window.addEventListener('beforeunload', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [historyName])

  const loadDatabases = useCallback(() => {
    window.api
      .databases(sid)
      .then((d) => {
        // the connection's "Database(s)" filter: comma separated names (case-insensitive)
        const only = (cfg.dbFilter ?? '')
          .split(',')
          .map((n) => n.trim().toLowerCase())
          .filter(Boolean)
        setDatabases(only.length ? d.filter((n) => only.includes(n.toLowerCase())) : d)
        setError('')
      })
      .catch((e) => setError(e.message))
  }, [sid, cfg.dbFilter])
  useEffect(loadDatabases, [loadDatabases, refreshKey])

  // keep autocomplete pointed at the active connection's current database
  useEffect(() => {
    if (!active) return
    completionSource.databases = databases
    completionSource.routines = []
    // ClickHouse: ask the server what it supports (its version decides)
    if (cfg.kind === 'clickhouse')
      window.api
        .chNames(sid)
        .then(setClickHouseNames)
        .catch(() => setClickHouseNames(null))
    else completionSource.ch = null
    completionSource.tablesOf = (d) =>
      window.api.objects(sid, d).then((o) => [...o.tables, ...o.views])
    completionSource.columnsOf = async (t) => {
      const names = (await window.api.columns(sid, db, t)).map((c) => c.name)
      // keep the table's existing spelling so it is not listed twice
      const key = Object.keys(completionSource.columns).find((k) => k.toLowerCase() === t.toLowerCase())
      if (names.length) completionSource.columns = { ...completionSource.columns, [key ?? t]: names }
      return names
    }
    let stale = false
    if (db) {
      // the object tree's table list goes first on the connection; autocomplete data follows it
      // (the same request is shared with the tree, so this costs nothing extra)
      window.api
        .tables(sid, db)
        .then((t) => {
          // table names are known now; their columns are read per table when asked for (monaco.ts) until the bulk list arrives
          if (!stale)
            completionSource.columns = Object.fromEntries([...t.tables, ...t.views].map((n) => [n, []]))
        })
        .catch(() => {})
        .then(() => {
          if (stale) return
          window.api
            .objects(sid, db)
            .then((o) => !stale && (completionSource.routines = [...o.procedures, ...o.functions]))
            .catch(() => {})
          // parameters of the stored routines, for the parameter hints (ClickHouse has none)
          if (cfg.kind !== 'clickhouse')
            window.api
              .query(
                sid,
                `SELECT SPECIFIC_NAME, GROUP_CONCAT(CONCAT(IFNULL(PARAMETER_MODE, ''), ' ', PARAMETER_NAME, ' ', DTD_IDENTIFIER) ORDER BY ORDINAL_POSITION SEPARATOR ', ') FROM information_schema.PARAMETERS WHERE SPECIFIC_SCHEMA = DATABASE() AND ORDINAL_POSITION > 0 GROUP BY SPECIFIC_NAME`
              )
              .then((r) => {
                if (stale) return
                const rs = r.results[0]
                completionSource.signatures = {}
                if (rs.kind === 'rows')
                  for (const row of rs.rows)
                    completionSource.signatures[String(row[0])] = `${row[0]}(${String(row[1]).trim()})`
              })
              .catch(() => {})
          // the biggest query goes last, so the quick ones are ready first
          window.api
            .allColumns(sid, db)
            .then((c) => !stale && (completionSource.columns = c))
            .catch(() => {})
        })
    } else completionSource.columns = {}
    return () => {
      stale = true
    }
  }, [active, databases, db, sid, refreshKey])

  const selectDb = async (name: string): Promise<void> => {
    try {
      if (name) await window.api.useDatabase(sid, name)
      setDb(name)
      setTable('')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  /** Runs DDL from dialogs / menus one statement at a time, recording each in History. */
  const exec = async (statements: string[]): Promise<void> => {
    for (const sql of statements) {
      try {
        const r = await window.api.query(sid, sql)
        addHistory({ time: new Date(), sql, ms: r.ms })
        if (r.database !== db) setDb(r.database)
      } catch (e) {
        addHistory({ time: new Date(), sql, error: (e as Error).message })
        throw e
      }
    }
  }
  const execOrTell = async (statements: string[]): Promise<boolean> => {
    try {
      await exec(statements)
      refresh()
      return true
    } catch (e) {
      await tell((e as Error).message)
      return false
    }
  }

  const current = (): QueryTabHandle | undefined => handles.current.get(activeTab)

  const newQuery = (title?: string, sql?: string, file?: string): void => {
    const id = nextId.current++
    setTabs((t) => [...t, { id, title: title ?? 'Query ' + id, sql, file }])
    setActiveTab(id)
  }
  const patchTab = (id: number, patch: Partial<Tab>): void =>
    setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)))

  // Ctrl+O / Ctrl+S / Save As
  const openFile = (file: string, text: string): void => {
    // an untouched, empty single tab is replaced, like SQLyog does
    const only = tabs.length === 1 ? tabs[0] : null
    if (only && !only.file && !only.dirty && !handles.current.get(only.id)?.getText()) {
      const id = nextId.current++
      handles.current.delete(only.id)
      setTabs([{ id, title: baseName(file), sql: text, file }])
      setActiveTab(id)
    } else newQuery(baseName(file), text, file)
  }
  const openDialog = async (): Promise<void> => {
    const file = await window.api.openSql()
    if (!file) return
    try {
      openFile(file, await window.api.readText(file))
    } catch (e) {
      await tell((e as Error).message)
    }
  }
  const saveTab = async (saveAs = false, id = activeTab): Promise<boolean> => {
    const tab = tabs.find((t) => t.id === id)
    const h = handles.current.get(id)
    if (!tab || !h) return false
    const file =
      !saveAs && tab.file
        ? tab.file
        : await window.api.saveAs(tab.file ?? tab.title + '.sql', 'sql')
    if (!file) return false
    try {
      await window.api.writeText(file, h.getText())
      h.markSaved()
      patchTab(id, { file, title: baseName(file), dirty: false })
      return true
    } catch (e) {
      await tell((e as Error).message)
      return false
    }
  }

  const closeQuery = async (id = activeTab): Promise<void> => {
    if (tabs.length === 1) return
    const tab = tabs.find((t) => t.id === id)
    if (tab?.dirty && !(await askConfirm(`${tab.title} has unsaved changes. Close it anyway?`)))
      return
    const i = tabs.findIndex((t) => t.id === id)
    const rest = tabs.filter((t) => t.id !== id)
    setTabs(rest)
    handles.current.delete(id)
    if (id === activeTab) setActiveTab(rest[Math.max(0, i - 1)].id)
  }

  const onSelect = async (s: TreeSel): Promise<void> => {
    const t0 = s.kind === 'table' || s.kind === 'view' ? s.name : s.table
    // moving to another table or database would drop unsaved grid edits
    if (((t0 && t0 !== table) || (s.db && s.db !== db)) && !(await confirmDiscard(sid))) return
    setSel(s)
    if (s.db && s.db !== db) await selectDb(s.db)
    const t = s.kind === 'table' || s.kind === 'view' ? s.name : s.table
    if (t || s.kind === 'db') setTable(t)
  }

  const openTable = async (d: string, t: string): Promise<void> => {
    if (d !== db) await selectDb(d)
    setTable(t)
    current()?.showTableData()
  }

  // what F4 / F6 / Ctrl+Alt+… act on: the tree selection, else the current database / table
  const ctxDb = sel?.db || db
  const ctxTable =
    sel && (sel.kind === 'table' || sel.kind === 'view')
      ? sel.name
      : sel?.table || (sel ? '' : table)
  const needTable = async (): Promise<string | null> => {
    if (ctxTable) return ctxTable
    await tell('Select a table in the Object Browser first.')
    return null
  }
  const needDb = async (): Promise<string | null> => {
    if (ctxDb) return ctxDb
    await tell('Select a database first.')
    return null
  }

  const createObject = async (kind: RoutineKind): Promise<void> => {
    const d = await needDb()
    if (!d) return
    const name = await ask(`Enter new ${LABEL[kind].toLowerCase()} name`)
    if (!name) return
    newQuery(
      `Create ${LABEL[kind]}`,
      createTemplate(kind, d, name, kind === 'trigger' || kind === 'view' ? ctxTable : '')
    )
  }

  const alterObject = async (kind: RoutineKind, d: string, name: string): Promise<void> => {
    try {
      const ddl = await window.api.objectDdl(sid, kind, d, name)
      const sql =
        kind === 'view'
          ? `USE ${q(d)};\n\n${ddl.replace(/^CREATE\b/i, 'ALTER')};\n`
          : `DELIMITER $$\n\nUSE ${q(d)}$$\n\nDROP ${kind.toUpperCase()} IF EXISTS ${q(name)}$$\n\n${ddl}$$\n\nDELIMITER ;\n`
      newQuery(`Alter ${LABEL[kind]}: ${name}`, sql)
    } catch (e) {
      await tell((e as Error).message)
    }
  }

  const designer = async (tab: DesignerTab, create = false): Promise<void> => {
    const d = await needDb()
    if (!d) return
    if (create) return setDialog({ type: 'designer', db: d, table: null, tab })
    const t = await needTable()
    if (t) setDialog({ type: 'designer', db: d, table: t, tab })
  }

  const template = async (kind: 'insert' | 'update' | 'delete' | 'select'): Promise<void> => {
    const t = await needTable()
    if (!t) return
    const cols = (await window.api.columns(sid, ctxDb, t)).map((c) => c.name)
    const name = `${q(ctxDb)}.${q(t)}`
    const text = {
      insert: `INSERT INTO ${name}\n            (${cols.map(q).join(',\n             ')})\nVALUES (${cols.map((c) => `'${c}'`).join(',\n        ')});`,
      update: `UPDATE ${name}\nSET ${cols.map((c) => `${q(c)} = '${c}'`).join(',\n  ')}\nWHERE \`condition\`;`,
      delete: `DELETE\nFROM ${name}\nWHERE \`condition\`;`,
      select: `SELECT\n  ${cols.map(q).join(',\n  ')}\nFROM ${name}\nLIMIT 0, 1000;`
    }[kind]
    current()?.insertText(text)
  }

  const schemaHtml = async (): Promise<void> => {
    const d = await needDb()
    if (!d) return
    const file = await window.api.saveAs(`${d}.html`, 'html')
    if (!file) return
    try {
      await window.api.schemaHtml(sid, d, file)
      await window.api.openPath(file)
    } catch (e) {
      await tell((e as Error).message)
    }
  }

  const action = async (a: Action): Promise<void> => {
    const k = sel?.kind
    switch (a) {
      case 'create': // F4 depends on what is selected, like SQLyog
        if (k === 'server') return setDialog({ type: 'database', db: null })
        if (k === 'index' || sel?.folder === 'indexes') return designer('indexes')
        if (k === 'column' || sel?.folder === 'columns') return designer('columns')
        if (k === 'view' || sel?.folder === 'views') return createObject('view')
        if (k === 'procedure' || sel?.folder === 'procedures') return createObject('procedure')
        if (k === 'function' || sel?.folder === 'functions') return createObject('function')
        if (k === 'trigger' || sel?.folder === 'triggers') return createObject('trigger')
        if (k === 'event' || sel?.folder === 'events') return createObject('event')
        return designer('columns', true)
      case 'alter': // F6
        if (k === 'db') return setDialog({ type: 'database', db: sel!.db })
        if (
          k === 'view' ||
          k === 'procedure' ||
          k === 'function' ||
          k === 'trigger' ||
          k === 'event'
        )
          return alterObject(k, sel!.db, sel!.name)
        if (k === 'index' || sel?.folder === 'indexes') return designer('indexes')
        if (!ctxTable && ctxDb) return setDialog({ type: 'database', db: ctxDb })
        return designer('columns')
      case 'indexes':
        return designer('indexes')
      case 'fks':
        return designer('fks')
      case 'createDb':
        return setDialog({ type: 'database', db: null })
      case 'reorder': {
        const t = await needTable()
        if (t) setDialog({ type: 'reorder', db: ctxDb, table: t })
        return
      }
      case 'diagnostics': {
        const d = await needDb()
        if (d) setDialog({ type: 'diagnostics', db: d, table: ctxTable })
        return
      }
      case 'tplInsert':
        return template('insert')
      case 'tplUpdate':
        return template('update')
      case 'tplDelete':
        return template('delete')
      case 'tplSelect':
        return template('select')
      case 'exportTable': {
        const t = await needTable()
        if (t) setDialog({ type: 'export', sql: `SELECT * FROM ${q(ctxDb)}.${q(t)}`, name: t })
        return
      }
      case 'exportResult':
        return current()?.exportResult()
      case 'backup': {
        const d = await needDb()
        if (d)
          setDialog({
            type: 'backup',
            db: d,
            tables: k === 'table' && sel ? [sel.name] : undefined
          })
        return
      }
      case 'script':
        return setDialog({ type: 'script' })
      case 'schemaHtml':
        return schemaHtml()
      case 'info':
        return current()?.showInfo()
      case 'history':
        return current()?.showHistory()
      case 'filter':
        return current()?.openFilter()
      case 'txBegin':
        return void execOrTell(['START TRANSACTION'])
      case 'txCommit':
        return void execOrTell(['COMMIT'])
      case 'txRollback':
        return void execOrTell(['ROLLBACK'])
      case 'txSavepoint': {
        const name = await ask('Savepoint name')
        if (name) await execOrTell([`SAVEPOINT ${q(name)}`])
        return
      }
      case 'txRollbackTo': {
        const name = await ask('Roll back to savepoint')
        if (name) await execOrTell([`ROLLBACK TO SAVEPOINT ${q(name)}`])
        return
      }
      case 'txAutocommit':
        return void execOrTell([`SET autocommit = ${tx.autocommit ? 0 : 1}`])
      case 'txIsolationRU':
      case 'txIsolationRC':
      case 'txIsolationRR':
      case 'txIsolationSer': {
        const level = {
          txIsolationRU: 'READ UNCOMMITTED',
          txIsolationRC: 'READ COMMITTED',
          txIsolationRR: 'REPEATABLE READ',
          txIsolationSer: 'SERIALIZABLE'
        }[a]
        return void execOrTell([`SET SESSION TRANSACTION ISOLATION LEVEL ${level}`])
      }
      case 'open':
        return openDialog()
      case 'renameTab': {
        const title = await ask('Rename tab', tabs.find((t) => t.id === activeTab)?.title ?? '')
        if (title) patchTab(activeTab, { title })
        return
      }
      case 'save':
        return void saveTab()
      case 'saveAs':
        return void saveTab(true)
      case 'importCsv': {
        const t = await needTable()
        if (t) setDialog({ type: 'importCsv', db: ctxDb, table: t })
        return
      }
      case 'copyDb': {
        const d = await needDb()
        if (d) setDialog({ type: 'copy', db: d })
        return
      }
      case 'copyTables': {
        const t = await needTable()
        if (t) setDialog({ type: 'copy', db: ctxDb, tables: [t] })
        return
      }
      case 'users':
        return setDialog({ type: 'users' })
      case 'processlist':
      case 'status':
      case 'variables':
        return setDialog({ type: 'server', tab: a })
      case 'flush':
        return setDialog({ type: 'flush' })
      case 'templates':
        return setDialog({ type: 'templates' })
    }
  }

  // F2 / Del / Shift+Del in the Object Browser
  const onTreeKey = async (key: TreeKey, s: TreeSel): Promise<void> => {
    const n = `${q(s.db)}.${q(s.name)}`
    if (key === 'rename') {
      if (s.kind !== 'table' && s.kind !== 'view' && s.kind !== 'trigger' && s.kind !== 'event')
        return
      const name = await ask(`Rename ${s.kind} ${s.name} to`, s.name)
      if (!name || name === s.name) return
      if (s.kind === 'trigger') {
        // MySQL has no RENAME TRIGGER: re-create it under the new name
        const ddl = await window.api.objectDdl(sid, 'trigger', s.db, s.name)
        const created = ddl.replace(
          /\bTRIGGER\s+(`(?:[^`]|``)+`|\w+)(\.(`(?:[^`]|``)+`|\w+))?/i,
          `TRIGGER ${q(s.db)}.${q(name)}`
        )
        await execOrTell([`USE ${q(s.db)}`, `DROP TRIGGER ${n}`, created])
      } else if (s.kind === 'event')
        await execOrTell([`ALTER EVENT ${n} RENAME TO ${q(s.db)}.${q(name)}`])
      else await execOrTell([`RENAME TABLE ${n} TO ${q(s.db)}.${q(name)}`])
      setSel({ ...s, name, table: s.kind === 'table' || s.kind === 'view' ? name : s.table })
      if (table === s.name) setTable(name)
      return
    }
    if (key === 'truncate') {
      if (s.kind === 'table') {
        if (
          await askConfirm(
            `Do you really want to truncate table ${s.name}? All rows will be deleted.`
          )
        )
          await execOrTell([`TRUNCATE TABLE ${n}`])
      } else if (s.kind === 'db') {
        const tables = (await window.api.objects(sid, s.db)).tables
        if (
          !(await askConfirm(
            `Do you really want to truncate all ${tables.length} table(s) of ${s.db}?`
          ))
        )
          return
        await execOrTell([
          'SET @OLD_FK = @@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS = 0',
          ...tables.map((t) => `TRUNCATE TABLE ${q(s.db)}.${q(t)}`),
          'SET FOREIGN_KEY_CHECKS = @OLD_FK'
        ])
      }
      return
    }
    // drop
    const what: Partial<Record<TreeSel['kind'], string>> = {
      db: 'DATABASE',
      table: 'TABLE',
      view: 'VIEW',
      procedure: 'PROCEDURE',
      function: 'FUNCTION',
      trigger: 'TRIGGER',
      event: 'EVENT'
    }
    let sql: string
    if (s.kind === 'column') sql = `ALTER TABLE ${q(s.db)}.${q(s.table)} DROP COLUMN ${q(s.name)}`
    else if (s.kind === 'index')
      sql = `ALTER TABLE ${q(s.db)}.${q(s.table)} ${s.name === 'PRIMARY' ? 'DROP PRIMARY KEY' : 'DROP INDEX ' + q(s.name)}`
    else if (what[s.kind]) sql = `DROP ${what[s.kind]} ${s.kind === 'db' ? q(s.db) : n}`
    else return
    if (!(await askConfirm(`Do you really want to drop the ${s.kind} ${s.name}?\n\n${sql}`))) return
    if (await execOrTell([sql])) {
      setSel(s.kind === 'db' ? null : { kind: 'db', db: s.db, name: s.db, table: '' })
      if (s.kind === 'db' && db === s.db) setDb('')
      if (s.kind === 'table' && table === s.name) setTable('')
    }
  }

  // double-click in the Object Browser: put the name at the cursor (SQLyog: "Paste object name in editor on double-click")
  const onPaste = (s: TreeSel): void => {
    const plain = /^[A-Za-z_][A-Za-z0-9_$]*$/.test(s.name) && !RESERVED.has(s.name.toLowerCase())
    if (hidden.editor) setHidden((h) => ({ ...h, editor: false }))
    current()?.insertText(plain ? s.name : '`' + s.name.replace(/`/g, '``') + '`')
  }

  const onActivate = (s: TreeSel): void => {
    if (s.kind === 'table' || s.kind === 'view') openTable(s.db, s.name)
    else if (
      s.kind === 'procedure' ||
      s.kind === 'function' ||
      s.kind === 'trigger' ||
      s.kind === 'event'
    )
      alterObject(s.kind, s.db, s.name)
  }

  // right-click menus of the Object Browser, with SQLyog's labels and shortcuts
  const menuFor = (s: TreeSel): MenuItem[] => {
    const it = (label: string, onClick: () => void, shortcut?: string): MenuItem => ({
      label,
      onClick,
      shortcut
    })
    const copyName = it('Copy Name', () => navigator.clipboard.writeText(s.name))
    const refreshItem = it('Refresh Object Browser', refresh, 'F5')
    const key = (k: TreeKey) => () => onTreeKey(k, s)
    switch (s.kind) {
      case 'server':
        return [
          refreshItem,
          it('Collapse All in Object Browser', () => setTreeKey((k) => k + 1), 'Shift+{-}'),
          'separator',
          it('Create Database…', () => action('createDb'), 'Ctrl+D'),
          it('Execute SQL Script…', () => action('script'), 'Ctrl+Shift+Q'),
          'separator',
          it('Change Object Browser Color…', () => setDialog({ type: 'color' }))
        ]
      case 'db':
        return [
          it('Create Database…', () => action('createDb'), 'Ctrl+D'),
          it('Alter Database…', () => setDialog({ type: 'database', db: s.db }), 'F6'),
          it('Copy Database To Different Host/Database…', () => action('copyDb')),
          it('Create Table…', () => designer('columns', true), 'F4'),
          it('Create View…', () => createObject('view')),
          it('Create Stored Procedure…', () => createObject('procedure')),
          it('Create Function…', () => createObject('function')),
          it('Create Trigger…', () => createObject('trigger')),
          it('Create Event…', () => createObject('event')),
          'separator',
          it(
            'Backup Database As SQL Dump…',
            () => setDialog({ type: 'backup', db: s.db }),
            'Ctrl+Alt+E'
          ),
          it('Execute SQL Script…', () => action('script'), 'Ctrl+Shift+Q'),
          it('Create Schema For Database In HTML…', schemaHtml, 'Ctrl+Shift+Alt+S'),
          it('Table Diagnostics…', () => action('diagnostics'), 'Ctrl+Alt+T'),
          'separator',
          it('Truncate Database…', key('truncate'), 'Shift+Del'),
          it('Drop Database…', key('drop'), 'Del'),
          copyName,
          refreshItem
        ]
      case 'folder':
        if (s.folder === 'columns')
          return [it('Manage Columns', () => designer('columns'), 'F6'), refreshItem]
        if (s.folder === 'indexes')
          return [
            it('Create Index…', () => designer('indexes'), 'F4'),
            it('Manage Indexes…', () => designer('indexes'), 'F7'),
            refreshItem
          ]
        return [
          it(
            `Create ${s.folder === 'tables' ? 'Table' : LABEL[s.folder!.slice(0, -1) as RoutineKind]}…`,
            () => action('create'),
            'F4'
          ),
          refreshItem
        ]
      case 'table':
        return [
          it('Open Table', () => openTable(s.db, s.name), 'F11'),
          it('Create Table…', () => designer('columns', true), 'F4'),
          it('Alter Table…', () => designer('columns'), 'F6'),
          it('Manage Indexes…', () => designer('indexes'), 'F7'),
          it('Relationships/Foreign Keys…', () => designer('fks'), 'F10'),
          it('Reorder Column(s)…', () => action('reorder'), 'Ctrl+Alt+R'),
          it('Import CSV Data Using LOAD LOCAL…', () => action('importCsv'), 'Ctrl+Shift+M'),
          it('Copy Table(s) To Different Host/Database…', () => action('copyTables')),
          it('Create Trigger…', () => createObject('trigger')),
          it('Duplicate Table Structure/Data…', () =>
            setDialog({ type: 'dup', db: s.db, table: s.name })),
          it('Rename Table', key('rename'), 'F2'),
          it('Truncate Table…', key('truncate'), 'Shift+Del'),
          it('Drop Table From Database…', key('drop'), 'Del'),
          'separator',
          it('Export Table Data As…', () => action('exportTable'), 'Ctrl+Alt+C'),
          it(
            'Backup Table(s) As SQL Dump…',
            () => setDialog({ type: 'backup', db: s.db, tables: [s.name] }),
            'Ctrl+Alt+E'
          ),
          it('Table Diagnostics…', () => action('diagnostics'), 'Ctrl+Alt+T'),
          'separator',
          it('INSERT INTO <tablename>…', () => template('insert'), 'Alt+Shift+I'),
          it('UPDATE <tablename> SET…', () => template('update'), 'Alt+Shift+U'),
          it('DELETE FROM <tablename>…', () => template('delete'), 'Alt+Shift+D'),
          it('SELECT <col-1>…<col-n> FROM…', () => template('select'), 'Alt+Shift+S'),
          'separator',
          copyName,
          refreshItem
        ]
      case 'view':
        return [
          it('Open View', () => openTable(s.db, s.name), 'F11'),
          it('Create View…', () => createObject('view'), 'F4'),
          it('Alter View…', () => alterObject('view', s.db, s.name), 'F6'),
          it('Rename View', key('rename'), 'F2'),
          it('Drop View…', key('drop'), 'Del'),
          'separator',
          it('Export View Data As…', () => action('exportTable'), 'Ctrl+Alt+C'),
          it('SELECT <col-1>…<col-n> FROM…', () => template('select'), 'Alt+Shift+S'),
          copyName,
          refreshItem
        ]
      case 'procedure':
      case 'function':
      case 'trigger':
      case 'event':
        return [
          it(`Create ${LABEL[s.kind]}…`, () => createObject(s.kind as RoutineKind), 'F4'),
          it(
            `Alter ${LABEL[s.kind]}…`,
            () => alterObject(s.kind as RoutineKind, s.db, s.name),
            'F6'
          ),
          ...(s.kind === 'trigger' || s.kind === 'event'
            ? [it(`Rename ${LABEL[s.kind]}`, key('rename'), 'F2')]
            : []),
          it(`Drop ${LABEL[s.kind]}…`, key('drop'), 'Del'),
          copyName,
          refreshItem
        ]
      case 'column':
        return [
          it('Manage Columns', () => designer('columns'), 'F6'),
          it('Drop Column…', key('drop'), 'Del'),
          copyName
        ]
      case 'index':
        return [
          it('Create Index…', () => designer('indexes'), 'F4'),
          it('Edit Index…', () => designer('indexes'), 'F6'),
          it('Drop Index…', key('drop'), 'Del'),
          copyName
        ]
    }
  }

  const cycleQueryTab = (d: number): boolean => {
    if (tabs.length < 2) return false
    const i = tabs.findIndex((t) => t.id === activeTab)
    setActiveTab(tabs[(i + d + tabs.length) % tabs.length].id)
    return true
  }

  useImperativeHandle(ref, () => ({
    run: (m) => current()?.run(m),
    format: (s) => current()?.format(s),
    edit: (a) => current()?.edit(a),
    newQuery: () => newQuery(),
    closeQuery: () => closeQuery(),
    refresh,
    openTable: () => current()?.showTableData(),
    toggleText: () => current()?.toggleText(),
    togglePane: (n) =>
      setHidden((h) =>
        n === 1
          ? { ...h, tree: !h.tree }
          : n === 2
            ? { ...h, results: !h.results }
            : { ...h, editor: !h.editor }
      ),
    action: (a) => void action(a),
    currentSql: () => current()?.getText() ?? '',
    insertText: (text) => current()?.insertText(text),
    editorAction: (id) => current()?.editorAction(id),
    cycleTab: cycleQueryTab,
    openFile,
    snapshot: () => ({
      db,
      tabs: tabs.map((t) => ({
        title: t.title,
        sql: handles.current.get(t.id)?.getText() ?? t.sql ?? '',
        file: t.file
      }))
    }),
    hasUnsaved: () => tabs.some((t) => t.dirty),
    hasOpenTransaction: () => tx.open,
    runScriptFile: (file) => setDialog({ type: 'script', file })
  }))

  const closeDialog = (): void => setDialog(null)

  /** SQLyog's right-click menu of the query editor */
  const editorMenuItems = (): MenuItem[] => {
    const it = (
      label: string,
      onClick: () => void,
      shortcut?: string,
      disabled = false
    ): MenuItem => ({
      label,
      onClick,
      shortcut,
      disabled
    })
    const ed = (id: string) => () => current()?.editorAction(id)
    const hide = (k: 'tree' | 'results' | 'editor') => () =>
      setHidden((h) => ({ ...h, [k]: !h[k] }))
    const several = tabs.length > 1
    return [
      it('Refresh Object Browser', refresh, 'F5'),
      it('Change Object Browser Color…', () => setDialog({ type: 'color' })),
      it('Collapse All in Object Browser', () => setTreeKey((k) => k + 1), 'Shift+{-}'),
      'separator',
      {
        label: 'Execute Query',
        submenu: [
          it('Execute Current Query', () => current()?.run('current'), 'F9'),
          it('Execute Selected Query', () => current()?.run('selected'), 'Ctrl+F9'),
          it('Execute All Queries', () => current()?.run('all'), 'Shift+F9')
        ]
      },
      {
        label: 'Execute Explain',
        submenu: [
          it('Explain Current Query', () => current()?.run('current', true)),
          it('Explain Selected Query', () => current()?.run('selected', true))
        ]
      },
      'separator',
      {
        label: 'SQL Formatter',
        submenu: [
          it('Format Current Query', () => current()?.format('current'), 'F12'),
          it('Format Selected Query', () => current()?.format('selected'), 'Ctrl+F12'),
          it('Format All Queries', () => current()?.format('all'), 'Shift+F12')
        ]
      },
      it('Insert Templates…', () => void action('templates'), 'Ctrl+Shift+T'),
      'separator',
      it('Undo', ed('undo'), 'Ctrl+Z'),
      it('Redo', ed('redo'), 'Ctrl+Y'),
      'separator',
      it('Cut', ed('editor.action.clipboardCutAction'), 'Ctrl+X'),
      it('Copy', ed('editor.action.clipboardCopyAction'), 'Ctrl+C'),
      it('Copy With Normalized Whitespace', () => current()?.copyNormalized(), 'Alt+C'),
      it('Paste', ed('editor.action.clipboardPasteAction'), 'Ctrl+V'),
      it('Insert From File…', async () => {
        const f = await window.api.openSql()
        if (f) current()?.insertText(await window.api.readText(f))
      }),
      it('Select All', ed('editor.action.selectAll'), 'Ctrl+A'),
      'separator',
      it('Find…', ed('actions.find'), 'Ctrl+F'),
      it('Find Next', ed('editor.action.nextMatchFindAction'), 'F3'),
      it('Replace…', ed('editor.action.startFindReplace'), 'Ctrl+H'),
      it('Go To…', ed('editor.action.gotoLine'), 'Ctrl+G'),
      'separator',
      it('List All Tags', ed('editor.action.triggerSuggest'), 'Ctrl+Space'),
      it('List Matching Tags', ed('editor.action.triggerSuggest'), 'Ctrl+Enter'),
      it(
        'List Function and Routine Parameters',
        ed('editor.action.triggerParameterHints'),
        'Ctrl+Shift+Space'
      ),
      'separator',
      it('Hide Object Browser', hide('tree'), 'Ctrl+Shift+1'),
      it('Hide Result Pane', hide('results'), 'Ctrl+Shift+2'),
      it('Hide SQL Editor', hide('editor'), 'Ctrl+Shift+3'),
      'separator',
      it('Switch To Previous Tab', () => void cycleQueryTab(-1), 'Ctrl+PgUp', !several),
      it('Switch To Next Tab', () => void cycleQueryTab(1), 'Ctrl+PgDn', !several),
      'separator',
      {
        label: 'Advanced',
        submenu: [
          it('Make Selection Uppercase', () => current()?.edit('upper'), 'Ctrl+Shift+U'),
          it('Make Selection Lowercase', () => current()?.edit('lower'), 'Ctrl+Shift+L'),
          it('Comment Selection', () => current()?.edit('comment'), 'Ctrl+Shift+C'),
          it('Remove Comment From Selection', () => current()?.edit('uncomment'), 'Ctrl+Shift+R'),
          'separator',
          it('Rename Tab', () => void action('renameTab'), 'Alt+F2'),
          it('Show Result In Text', () => current()?.toggleText(), 'Ctrl+L')
        ]
      }
    ]
  }

  return (
    <div className="workspace" style={{ display: active ? 'flex' : 'none' }}>
      <div className="toolbar">
        <button
          title="Execute Query (F9)"
          disabled={running}
          onClick={() => current()?.run('current')}
        >
          <Icon name="play" size={13} /> Execute
        </button>
        <button
          title="Execute All Queries (Shift+F9)"
          disabled={running}
          onClick={() => current()?.run('all')}
        >
          <Icon name="fast" /> All
        </button>
        <button title="Stop" disabled={!running} onClick={() => window.api.cancel(sid)}>
          <Icon name="stop" size={13} /> Stop
        </button>
        <button
          title="Open a fresh connection to the server (keeps the selected database)"
          disabled={running}
          onClick={async () => {
            try {
              await window.api.reconnect(sid)
              setError('')
              refresh()
              await tell('Reconnected.')
            } catch (e) {
              await tell('Could not reconnect: ' + (e as Error).message)
            }
          }}
        >
          <Icon name="reconnect" /> Reconnect
        </button>
        {cfg.protect && (
          <span className="prod-badge" title="Production connection: risky statements ask first">
            PRODUCTION
          </span>
        )}
        <span className="sep" />
        <button title="New Query Editor (Ctrl+T)" onClick={() => newQuery()}>
          <Icon name="plus" /> Query
        </button>
        <button title="Refresh Object Browser (F5)" onClick={refresh}>
          <Icon name="refresh" /> Refresh
        </button>
        <button title="Format Current Query (F12)" onClick={() => current()?.format('current')}>
          <Icon name="format" /> Format
        </button>
        <span className="sep" />
        <button
          title="Create Table (F4)"
          disabled={cfg.kind === 'clickhouse'}
          onClick={() => designer('columns', true)}
        >
          New Table
        </button>
        <button title="Export Table Data As… (Ctrl+Alt+C)" onClick={() => action('exportTable')}>
          Export
        </button>
        <button
          title="Backup Database As SQL Dump (Ctrl+Alt+E)"
          disabled={cfg.kind === 'clickhouse'}
          onClick={() => action('backup')}
        >
          Backup
        </button>
        <button
          title="Execute SQL Script (Ctrl+Shift+Q)"
          disabled={cfg.kind === 'clickhouse'}
          onClick={() => action('script')}
        >
          Import SQL
        </button>
        <span className="sep" />
        <select value={db} onChange={(e) => selectDb(e.target.value)} title="Current database">
          <option value="">(no database)</option>
          {databases.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <span className="sep" />
        <label title="Append LIMIT to SELECT statements that have none">
          <input
            type="checkbox"
            checked={limitRows}
            onChange={(e) => setLimitRows(e.target.checked)}
          />{' '}
          Limit rows
        </label>
        <input
          className="small-num"
          type="number"
          min={1}
          value={rowLimit || ''}
          placeholder="all"
          title="Empty = every row"
          disabled={!limitRows}
          // an emptied box means no limit (it used to snap back to 1 and every query returned one row)
          onChange={(e) => setRowLimit(Math.max(0, Math.floor(Number(e.target.value)) || 0))}
        />
      </div>

      <div className="main">
        {!hidden.tree && (
          <>
            <div
              className="side"
              style={{ width: treeW, '--conn-color': cfg.color } as React.CSSProperties}
            >
              <ObjectTree
                key={treeKey}
                currentDb={db}
                sessionId={sid}
                label={`${cfg.user}@${cfg.host}`}
                databases={databases}
                refreshKey={refreshKey}
                sel={sel}
                onSelect={onSelect}
                onActivate={onActivate}
                onPaste={onPaste}
                onKey={onTreeKey}
                menuFor={menuFor}
              />
            </div>
            <Splitter dir="col" value={treeW} min={120} onChange={setTreeW} />
          </>
        )}
        <div className="content">
          <div className="tabs">
            {tabs.map((t) => (
              <div
                key={t.id}
                className={
                  'tab' +
                  (t.id === activeTab ? ' active' : '') +
                  (dragTab === t.id ? ' dragging' : '')
                }
                onClick={() => setActiveTab(t.id)}
                onAuxClick={(e) => e.button === 1 && closeQuery(t.id)}
                // drag a tab onto another to put it there
                draggable
                onDragStart={(e) => {
                  setDragTab(t.id)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(e) => {
                  if (dragTab === null || dragTab === t.id) return
                  e.preventDefault()
                  setTabs((ts) => {
                    const from = ts.findIndex((x) => x.id === dragTab)
                    const to = ts.findIndex((x) => x.id === t.id)
                    const next = [...ts]
                    next.splice(to, 0, next.splice(from, 1)[0])
                    return next
                  })
                }}
                onDragEnd={() => setDragTab(null)}
              >
                {t.dirty ? '* ' : ''}
                {t.title}
                {tabs.length > 1 && (
                  <span
                    className="close"
                    onClick={(e) => {
                      e.stopPropagation()
                      closeQuery(t.id)
                    }}
                  >
                    ×
                  </span>
                )}
              </div>
            ))}
            <button
              className="tab-add"
              title="New Query Editor (Ctrl+T)"
              onClick={() => newQuery()}
            >
              +
            </button>
          </div>
          {tabs.map((t) => (
            <QueryTab
              key={t.id}
              ref={(h) => {
                if (h) handles.current.set(t.id, h)
              }}
              sessionId={sid}
              visible={t.id === activeTab}
              limitRows={limitRows && rowLimit > 0}
              rowLimit={rowLimit}
              protect={!!cfg.protect}
              readOnly={cfg.kind === 'clickhouse'}
              language={cfg.kind === 'clickhouse' ? 'clickhouse' : 'mysql'}
              db={db}
              table={table}
              tableRefreshKey={refreshKey}
              hideEditor={hidden.editor}
              hideResults={hidden.results}
              onDbChange={(d) => d !== db && (setDb(d), setTable(''))}
              onStatus={setStatus}
              onRunning={setRunning}
              initialSql={t.sql}
              sel={sel}
              history={history}
              onHistory={addHistory}
              onClearHistory={() => {
                setHistory([])
                window.api.saveSettings(historyName, []).catch(() => {})
              }}
              onExport={(sql, name) => setDialog({ type: 'export', sql, name })}
              onEditorMenu={(x, y) => setEditorMenu({ x, y, items: editorMenuItems() })}
              onDirty={(dirty) => {
                if (dirty !== !!t.dirty) patchTab(t.id, { dirty })
              }}
            />
          ))}
        </div>
      </div>

      {editorMenu && <ContextMenu menu={editorMenu} onClose={() => setEditorMenu(null)} />}
      {dialog?.type === 'color' && (
        <BrowserColorDialog color={cfg.color} onPick={onColor} onClose={closeDialog} />
      )}
      {dialog?.type === 'dup' && (
        <DuplicateTableDialog
          sessionId={sid}
          db={dialog.db}
          table={dialog.table}
          onClose={closeDialog}
          onDone={(name) => {
            closeDialog()
            refresh()
            setTable(name)
          }}
        />
      )}
      {dialog?.type === 'designer' && (
        <TableDesigner
          key={`${dialog.db}.${dialog.table}.${dialog.tab}`}
          sessionId={sid}
          db={dialog.db}
          table={dialog.table}
          tab={dialog.tab}
          exec={exec}
          onSaved={(name) => {
            refresh()
            setTable(name)
          }}
          onClose={closeDialog}
        />
      )}
      {dialog?.type === 'database' && (
        <DatabaseDialog
          sessionId={sid}
          db={dialog.db}
          exec={exec}
          onDone={(d) => {
            closeDialog()
            refresh()
            if (!dialog.db) selectDb(d)
          }}
          onClose={closeDialog}
        />
      )}
      {dialog?.type === 'diagnostics' && (
        <DiagnosticsDialog
          sessionId={sid}
          db={dialog.db}
          table={dialog.table}
          exec={exec}
          onClose={closeDialog}
        />
      )}
      {dialog?.type === 'reorder' && (
        <ReorderDialog
          sessionId={sid}
          db={dialog.db}
          table={dialog.table}
          exec={exec}
          onDone={() => {
            closeDialog()
            refresh()
          }}
          onClose={closeDialog}
        />
      )}
      {dialog?.type === 'export' && (
        <ExportDialog sessionId={sid} sql={dialog.sql} name={dialog.name} onClose={closeDialog} />
      )}
      {dialog?.type === 'backup' && (
        <BackupDialog
          sessionId={sid}
          databases={databases}
          db={dialog.db}
          tables={dialog.tables}
          onClose={closeDialog}
        />
      )}
      {dialog?.type === 'importCsv' && (
        <ImportCsvDialog
          sessionId={sid}
          db={dialog.db}
          table={dialog.table}
          onDone={refresh}
          onClose={closeDialog}
        />
      )}
      {dialog?.type === 'copy' && (
        <CopyDbDialog
          sessionId={sid}
          db={dialog.db}
          tables={dialog.tables}
          targets={[{ sessionId: sid, label: `${cfg.name} (this connection)` }, ...targets]}
          onClose={() => {
            closeDialog()
            refresh()
          }}
        />
      )}
      {dialog?.type === 'users' && (
        <UserManagerDialog
          sessionId={sid}
          databases={databases}
          exec={exec}
          onClose={closeDialog}
        />
      )}
      {dialog?.type === 'server' && (
        <ServerDialog sessionId={sid} tab={dialog.tab} exec={exec} onClose={closeDialog} />
      )}
      {dialog?.type === 'flush' && <FlushDialog exec={exec} onClose={closeDialog} />}
      {dialog?.type === 'templates' && (
        <TemplatesDialog onInsert={(text) => current()?.insertText(text)} onClose={closeDialog} />
      )}
      {dialog?.type === 'script' && (
        <RunScriptDialog
          sessionId={sid}
          db={db}
          file={dialog.file}
          onDone={refresh}
          onClose={closeDialog}
        />
      )}

      <div className="statusbar">
        <span>
          {cfg.user}@{cfg.host}:{cfg.port}
        </span>
        <span>{/^ClickHouse|MariaDB/.test(info.serverVersion) ? '' : 'MySQL '}{info.serverVersion}</span>
        <span>DB: {db || '(none)'}</span>
        {tx.open && <span className="tx-open">⚠ Transaction open</span>}
        {!tx.autocommit && <span className="tx-open">Autocommit off</span>}
        <span className={info.sslCipher ? 'ssl on' : 'ssl'} title="Ssl_cipher of this session">
          {info.sslCipher ? `🔒 SSL: ${info.sslCipher}` : 'SSL: off'}
        </span>
        {status && (
          <>
            <span>Exec: {(status.ms / 1000).toFixed(3)} sec</span>
            <span>Total rows: {status.rows}</span>
          </>
        )}
        {error && <span className="err">{error}</span>}
      </div>
    </div>
  )
}
