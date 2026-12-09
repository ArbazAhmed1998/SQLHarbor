import { useImperativeHandle, useMemo, useRef, useState } from 'react'
import { CustomFilterDialog } from './MoreDialogs'
import Editor from '@monaco-editor/react'
import { format } from 'sql-formatter'
import type { editor } from 'monaco-editor'
import type { ResultSet } from '../../../shared/types'
import { monaco } from '../monaco'
import {
  splitStatements,
  statementAt,
  withRowLimit,
  withWhere,
  type Statement
} from '../../../shared/sqlsplit'
import { DataGrid, confirmDiscard, type ViewMode } from './DataGrid'
import { TableData } from './TableData'
import { InfoPane } from './InfoPane'
import { getPrefs, isDarkTheme, usePrefs } from '../prefs'
import type { TreeSel } from './ObjectTree'
import { Splitter } from './Splitter'
import { askConfirm } from './Ask'
import { riskOf } from '../../../shared/risky'
import { filterHistory, type HistoryItem } from '../../../shared/history'

export type RunMode = 'current' | 'selected' | 'all'
export type Scope = 'current' | 'selected' | 'all'

export interface QueryTabHandle {
  run: (mode: RunMode, explain?: boolean) => void
  /** copy the selection (or current line) with runs of whitespace collapsed to one space */
  copyNormalized: () => void
  format: (scope: Scope) => void
  edit: (action: 'upper' | 'lower' | 'comment' | 'uncomment') => void
  showTableData: () => void
  toggleText: () => void
  showInfo: () => void
  showHistory: () => void
  /** Custom Filter for the table shown in Table Data */
  openFilter: () => void
  /** Export All Rows Of Table Data/Result As (Ctrl+Shift+E) for the visible result */
  exportResult: () => void
  insertText: (text: string) => void
  getText: () => string
  /** run a Monaco command from the Edit menu (undo, find, …) */
  editorAction: (id: string) => void
  /** the current text is now what is on disk */
  markSaved: () => void
  focus: () => void
}

const KEYWORDS = new Set(
  `select from where and or not in is null like between join inner left right outer cross on group by order
   having limit offset insert into values update set delete create table alter drop add column index primary
   foreign references distinct union all exists case when then else end asc desc as use show describe explain
   truncate database if unique default auto_increment constraint view trigger procedure function commit
   rollback start transaction with using natural interval`.split(/\s+/)
)
const CH_FUNCTIONS = new Set(['count', 'sum', 'avg', 'min', 'max', 'if'])
const FUNCTIONS = new Set(
  `count sum avg min max now concat coalesce ifnull if date_format curdate round length lower upper trim
   substring replace cast convert group_concat`.split(/\s+/)
)

/** After a space, newline, "," ";" or "(" is typed, writes the word before it in capitals when it is an SQL keyword. */
function capitalise(e: editor.IStandaloneCodeEditor, ev: editor.IModelContentChangedEvent): void {
  const ch = ev.changes[0]
  if (!getPrefs().autoUpper || ev.changes.length !== 1 || ev.isUndoing || ev.isRedoing) return
  if (!ch.text || ch.text.length > 40 || /[A-Za-z0-9_]/.test(ch.text) || ch.rangeLength) return
  const model = e.getModel()!
  const line = ch.range.startLineNumber
  const col = ch.range.startColumn
  const before = model.getLineContent(line).slice(0, col - 1)
  const m = /(?<![\w$.`@])([A-Za-z_]+)$/.exec(before)
  if (!m) return
  const up = m[1].toUpperCase()
  if (m[1] === up) return
  // ClickHouse function names are case-sensitive (toString): only the SQL-standard ones are capitalised
  const fns = model.getLanguageId() === 'clickhouse' ? CH_FUNCTIONS : FUNCTIONS
  if (!KEYWORDS.has(up.toLowerCase()) && !(fns.has(up.toLowerCase()) && ch.text[0] === '(')) return
  // not inside a string or a comment
  const tokens = monaco.editor.tokenize(before, model.getLanguageId())[0] ?? []
  const at = [...tokens].reverse().find((t) => t.offset <= before.length - m[1].length)
  if (at && /string|comment/.test(at.type)) return
  queueMicrotask(() =>
    e.executeEdits('capitalise', [
      { range: new monaco.Range(line, col - m[1].length, line, col), text: up }
    ])
  )
}

export type HistoryEntry = HistoryItem

interface Props {
  ref: React.Ref<QueryTabHandle>
  sessionId: string
  visible: boolean
  limitRows: boolean
  rowLimit: number
  db: string
  table: string
  tableRefreshKey: number
  hideEditor: boolean
  /** ClickHouse: rows cannot be edited in the grid */
  readOnly?: boolean
  language?: 'mysql' | 'clickhouse'
  /** production connection: confirm risky statements */
  protect: boolean
  hideResults: boolean
  onDbChange: (db: string) => void
  onStatus: (s: { ms: number; rows: number }) => void
  onRunning: (r: boolean) => void
  initialSql?: string
  sel: TreeSel | null
  history: HistoryEntry[]
  onHistory: (e: HistoryEntry) => void
  onClearHistory: () => void
  onExport: (sql: string, name: string) => void
  /** right-click in the editor (page coordinates): the workspace builds SQLyog's editor menu */
  onEditorMenu: (x: number, y: number) => void
  /** text differs from the last open / save */
  onDirty: (dirty: boolean) => void
}

const quote = (s: string): string => '`' + s.replace(/`/g, '``') + '`'
const fmtSec = (ms: number): string => (ms / 1000).toFixed(3) + ' sec'

// sql: what ran (with the automatic LIMIT); orig: the statement as typed, used by Export All Rows
/** `where` / `limit` = what the Result toolbar added to the statement (limit 0 = every row) */
type Result = ResultSet & { id: number; sql: string; orig: string; where?: string; limit?: number }

const isSelect = (sql: string): boolean =>
  /^\s*\(?\s*select\b/i.test(sql.replace(/\/\*[\s\S]*?\*\/|(?:--[ \t]|#)[^\n]*/g, ' '))

/** Reload, # of rows, Filter… and WHERE above a Result grid, like Table Data's. */
function ResultBar(p: {
  r: Result
  rows: number
  onRerun: (o: { where?: string; limit?: number }) => void
  onFilter: () => void
}): React.JSX.Element {
  const [where, setWhere] = useState(p.r.where ?? '')
  const [limit, setLimit] = useState(String(p.r.limit || ''))
  const select = isSelect(p.r.orig)
  const applyLimit = (): void => {
    const n = Math.max(0, Math.floor(Number(limit) || 0))
    if (n !== (p.r.limit ?? -1) && select) p.onRerun({ limit: n })
  }
  return (
    <span className="pager-inline">
      <button title="Run the query again" onClick={() => p.onRerun({})}>
        ⟳
      </button>
      {p.r.truncated && (
        <span
          className="muted"
          title="The statement has more rows. Add a WHERE or LIMIT, or use Export for every row."
        >
          ⚠ first {p.r.truncated.toLocaleString()} rows only
        </span>
      )}
      <label>
        # of rows:
        <input
          type="number"
          min={0}
          disabled={!select}
          value={limit}
          placeholder={String(p.rows)}
          title="Empty or 0 = every row"
          onChange={(e) => setLimit(e.target.value)}
          onBlur={applyLimit}
          onKeyDown={(e) => e.key === 'Enter' && applyLimit()}
        />
      </label>
      <button
        title={select ? 'Custom Filter' : 'Only SELECT results can be filtered'}
        disabled={!select}
        onClick={p.onFilter}
      >
        ⏷ Filter…
      </button>
      <form
        className="where"
        onSubmit={(e) => {
          e.preventDefault()
          p.onRerun({ where })
        }}
      >
        WHERE
        <input
          value={where}
          disabled={!select}
          placeholder="e.g. id > 10 (Enter to apply)"
          onChange={(e) => setWhere(e.target.value)}
        />
      </form>
    </span>
  )
}

/** A SELECT whose columns all come from one table (no self-join, no duplicate names) can be edited. */
function sourceOf(r: Result): { db: string; table: string } | null {
  const c0 = r.columns[0]
  if (!/^\s*\(?\s*select\b/i.test(r.sql) || !c0?.orgTable || !c0.db) return null
  const one = r.columns.every(
    (c) => c.db === c0.db && c.orgTable === c0.orgTable && c.table === c0.table
  )
  const unique = new Set(r.columns.map((c) => c.orgName)).size === r.columns.length
  return one && unique ? { db: c0.db, table: c0.orgTable } : null
}

export function QueryTab({ ref, ...p }: Props): React.JSX.Element {
  const prefs = usePrefs()
  const savedVersion = useRef(1)
  const ed = useRef<editor.IStandaloneCodeEditor | null>(null)
  const [results, setResults] = useState<Result[]>([])
  const [view, setView] = useState<ViewMode>('grid')
  const [filterOpen, setFilterOpen] = useState(false)
  const [messages, setMessages] = useState('')
  const [hasError, setHasError] = useState(false)
  const [tab, setTab] = useState<string>('messages')
  const [running, setRunning] = useState(false)
  const [editorH, setEditorH] = useState(260)
  const runId = useRef(0)

  // the statements a run/format applies to, with the editor range they cover
  function target(scope: Scope): Statement[] {
    const e = ed.current!
    const model = e.getModel()!
    const text = model.getValue()
    const sel = e.getSelection()
    if (scope === 'all') return splitStatements(text)
    if (sel && !sel.isEmpty()) {
      const base = model.getOffsetAt(sel.getStartPosition())
      return splitStatements(model.getValueInRange(sel)).map((s) => ({
        ...s,
        start: s.start + base,
        end: s.end + base
      }))
    }
    if (scope === 'selected') return []
    const s = statementAt(text, model.getOffsetAt(e.getPosition()!))
    return s ? [s] : []
  }

  async function run(mode: RunMode, explain = false): Promise<void> {
    if (running || !ed.current) return
    const stmts = target(mode)
    if (!stmts.length || !(await confirmDiscard(p.sessionId))) return
    if (p.protect && !explain) {
      const bad = stmts.find((s) => riskOf(s.sql))
      if (
        bad &&
        !(await askConfirm(
          `PRODUCTION connection.\n\n${riskOf(bad.sql)}:\n\n${bad.sql.slice(0, 300)}\n\nRun it anyway?`
        ))
      )
        return
    }
    const id = ++runId.current
    setRunning(true)
    p.onRunning(true)
    const sets: Result[] = []
    const log: string[] = []
    let total = 0
    let rowsTotal = 0
    let failed = false
    let ok = 0
    let errors = 0
    let warnings = 0
    for (const [i, s] of stmts.entries()) {
      const sql = explain
        ? 'EXPLAIN ' + s.sql
        : p.limitRows
          ? withRowLimit(s.sql, p.rowLimit)
          : s.sql
      // History shows the statement as typed, without the row limit the app adds
      const logged = explain ? 'EXPLAIN ' + s.sql : s.sql
      const head = `Query: ${sql.length > 300 ? sql.slice(0, 300) + '…' : sql}\n\n`
      try {
        const r = await window.api.query(p.sessionId, sql)
        p.onHistory({ time: new Date(), sql: logged, ms: r.ms })
        total += r.ms
        ok++
        for (const res of r.results) if (res.kind === 'ok') warnings += res.warningStatus
        const lines: string[] = []
        for (const res of r.results) {
          if (res.kind === 'rows') {
            sets.push({ ...res, id: id * 1000 + i * 10 + sets.length, sql, orig: s.sql })
            rowsTotal += res.rows.length
            lines.push(
              `${res.rows.length} row(s) returned` +
                (res.truncated
                  ? ` — stopped at the first ${res.truncated.toLocaleString()} rows to keep SQLHarbor responsive. Add a WHERE or LIMIT, or use Export for every row.`
                  : '')
            )
          } else {
            lines.push(
              `${res.affectedRows} row(s) affected${res.warningStatus ? `, ${res.warningStatus} warning(s)` : ''}`
            )
          }
        }
        // the server's warnings (truncated values, …) belong in the Messages tab, like SQLyog's
        if (prefs.showWarnings && r.results.some((x) => x.kind === 'ok' && x.warningStatus > 0)) {
          try {
            const warn = (await window.api.query(p.sessionId, 'SHOW WARNINGS')).results[0]
            if (warn.kind === 'rows')
              for (const row of warn.rows) lines.push(`${row[0]} ${row[1]}: ${row[2]}`)
          } catch {
            // the warnings are a courtesy; the statement itself succeeded
          }
        }
        log.push(head + lines.join('\n') + `\n\nExecution Time : ${fmtSec(r.ms)}`)
        p.onDbChange(r.database)
      } catch (e) {
        p.onHistory({ time: new Date(), sql: logged, error: (e as Error).message })
        log.push(head + (e as Error).message)
        failed = true
        errors++
        if (prefs.haltOnError) break // SQLyog's default: abort on error
      }
    }
    if (id !== runId.current) return
    const sep = '\n' + '-'.repeat(60) + '\n\n'
    const summary = `${ok + errors} queries executed, ${ok} success, ${errors} errors, ${warnings} warnings\n\n`
    setMessages(
      summary + log.join(sep) + (stmts.length > 1 ? `${sep}Total Time     : ${fmtSec(total)}` : '')
    )
    setResults(sets)
    setHasError(failed)
    setTab(failed || !sets.length ? 'messages' : 'r0')
    setRunning(false)
    p.onRunning(false)
    p.onStatus({ ms: total, rows: rowsTotal })
  }

  function formatSql(scope: Scope): void {
    const e = ed.current
    if (!e) return
    const model = e.getModel()!
    const edits = target(scope).map((s) => {
      let text = s.sql
      try {
        text = format(s.sql, { language: p.language ?? 'mysql', keywordCase: prefs.keywordCase })
      } catch {
        // leave statements the formatter cannot parse unchanged
      }
      const a = model.getPositionAt(s.start)
      const b = model.getPositionAt(s.end)
      return { range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text }
    })
    e.pushUndoStop()
    e.executeEdits('format', edits)
    e.pushUndoStop()
  }

  function edit(action: 'upper' | 'lower' | 'comment' | 'uncomment'): void {
    const e = ed.current
    if (!e) return
    if (action === 'upper') return void e.trigger('kb', 'editor.action.transformToUppercase', null)
    if (action === 'lower') return void e.trigger('kb', 'editor.action.transformToLowercase', null)
    const model = e.getModel()!
    const sel = e.getSelection()!
    const edits: editor.IIdentifiedSingleEditOperation[] = []
    for (let ln = sel.startLineNumber; ln <= sel.endLineNumber; ln++) {
      const line = model.getLineContent(ln)
      if (action === 'comment') edits.push({ range: new monaco.Range(ln, 1, ln, 1), text: '-- ' })
      else {
        const m = /^(\s*)(-- ?|#)/.exec(line)
        if (m)
          edits.push({
            range: new monaco.Range(ln, m[1].length + 1, ln, m[0].length + 1),
            text: ''
          })
      }
    }
    e.pushUndoStop()
    e.executeEdits(action, edits)
    e.pushUndoStop()
  }

  useImperativeHandle(ref, () => ({
    run: (m, explain) => void run(m, explain),
    copyNormalized: () => {
      const e = ed.current
      const sel = e?.getSelection()
      if (!e || !sel) return
      const text = sel.isEmpty()
        ? e.getModel()!.getLineContent(sel.startLineNumber)
        : e.getModel()!.getValueInRange(sel)
      navigator.clipboard.writeText(text.replace(/\s+/g, ' ').trim())
    },
    format: formatSql,
    edit,
    showTableData: () => setTab('data'),
    toggleText: () => setView((v) => (v === 'text' ? 'grid' : 'text')),
    showInfo: () => setTab('info'),
    showHistory: () => setTab('history'),
    openFilter: () => {
      if (!p.table) return
      setTab('data')
      setFilterOpen(true)
    },
    exportResult,
    getText: () => ed.current?.getValue() ?? '',
    editorAction: (id) => {
      ed.current?.focus()
      ed.current?.trigger('menu', id, null)
    },
    markSaved: () => {
      savedVersion.current = ed.current?.getModel()?.getAlternativeVersionId() ?? 1
      p.onDirty(false)
    },
    insertText: (text) => {
      const e = ed.current
      if (!e) return
      e.executeEdits('template', [{ range: e.getSelection()!, text, forceMoveMarkers: true }])
      e.focus()
    },
    focus: () => ed.current?.focus()
  }))

  function exportResult(): void {
    const i = /^r(\d+)$/.exec(tab)?.[1]
    if (i !== undefined) {
      const r = results[Number(i)]
      p.onExport(r.orig, sourceOf(r)?.table ?? 'result')
    } else if (p.table) p.onExport(`SELECT * FROM ${quote(p.db)}.${quote(p.table)}`, p.table)
  }

  // re-run just the SELECT that produced this result set (after a save, or with a new WHERE / row limit)
  const [filterFor, setFilterFor] = useState<number | null>(null)
  const reload = async (
    i: number,
    over: { where?: string; limit?: number } = {}
  ): Promise<void> => {
    const cur = results[i]
    const where = over.where ?? cur.where ?? ''
    const limit = over.limit ?? cur.limit
    const filtered = where.trim() ? withWhere(cur.orig, where) : cur.orig
    const sql =
      limit === undefined
        ? where.trim()
          ? p.limitRows
            ? withRowLimit(filtered, p.rowLimit)
            : filtered
          : cur.sql
        : limit === 0
          ? filtered
          : withRowLimit(filtered, limit)
    try {
      const r = await window.api.query(p.sessionId, sql)
      p.onHistory({ time: new Date(), sql, ms: r.ms })
      const rows = r.results.find((x) => x.kind === 'rows')
      // the status bar (Exec time, Total rows) must show this run, or a refresh looks like it did nothing
      p.onStatus({ ms: r.ms, rows: rows ? rows.rows.length : 0 })
      if (rows)
        setResults((rs) =>
          rs.map((x, j) =>
            j === i ? { ...rows, id: Date.now(), sql, orig: x.orig, where, limit } : x
          )
        )
    } catch (e) {
      p.onHistory({ time: new Date(), sql, error: (e as Error).message })
      setMessages((m) => m + '\n\n' + (e as Error).message)
      setHasError(true)
      setTab('messages')
    }
  }

  const tabs: [string, string][] = [
    ...results.map((_, i) => [`r${i}`, `${i + 1} Result`] as [string, string]),
    ['messages', `${results.length + 1} Messages`],
    ['data', `${results.length + 2} Table Data`],
    ['info', `${results.length + 3} Info`],
    ['history', `${results.length + 4} History`]
  ]
  const [historyFilter, setHistoryFilter] = useState('')
  const [errorsOnly, setErrorsOnly] = useState(false)
  const shownHistory = useMemo(
    () => filterHistory(p.history, historyFilter, errorsOnly),
    [p.history, historyFilter, errorsOnly]
  )
  const insertHistory = (sql: string): void => {
    const e = ed.current
    if (!e) return
    e.executeEdits('history', [
      { range: e.getSelection()!, text: sql + (/;\s*$/.test(sql) ? '' : ';'), forceMoveMarkers: true }
    ])
    e.focus()
  }
  const historyText = [...shownHistory]
    .reverse()
    .map(
      (h) =>
        `/*[${h.time.toLocaleTimeString()}]${h.ms !== undefined ? `[${Math.round(h.ms)} ms]` : ''}${h.error ? `[error: ${h.error.split('\n').pop()}]` : ''}*/ ${h.sql};`
    )
    .join('\n')

  return (
    <div className="query-tab" style={{ display: p.visible ? 'flex' : 'none' }}>
      {/* hidden, not unmounted, so the editor keeps its text and undo history */}
      <div
        className="editor"
        style={
          p.hideEditor ? { display: 'none' } : p.hideResults ? { flex: 1 } : { height: editorH }
        }
      >
        <Editor
          theme={isDarkTheme(prefs) ? 'sqlharbor-dark' : 'sqlharbor-light'}
          defaultLanguage={p.language ?? 'mysql'}
          defaultValue={p.initialSql ?? ''}
          onMount={(e) => {
            ed.current = e
            savedVersion.current = e.getModel()!.getAlternativeVersionId()
            e.onDidChangeModelContent((ev) => {
              p.onDirty(e.getModel()!.getAlternativeVersionId() !== savedVersion.current)
              capitalise(e, ev)
            })
            // SQLyog's own editor menu replaces Monaco's (command palette etc.)
            e.onContextMenu((ev) => p.onEditorMenu(ev.event.posx, ev.event.posy))
            e.focus()
          }}
          options={{
            minimap: { enabled: false },
            fontSize: prefs.editorFontSize,
            fontFamily: prefs.editorFont,
            lineHeight: Math.round(prefs.editorFontSize * 1.6),
            quickSuggestions: prefs.autocomplete,
            suggestOnTriggerCharacters: prefs.autocomplete,
            automaticLayout: true,
            scrollBeyondLastLine: false,
            wordBasedSuggestions: 'off',
            renderLineHighlight: 'all',
            contextmenu: false,
            tabSize: prefs.tabSize,
            wordWrap: prefs.wordWrap ? 'on' : 'off'
          }}
        />
      </div>
      {filterFor !== null && results[filterFor] && (
        <CustomFilterDialog
          db={p.db}
          table="result"
          from="(result of the statement)"
          columns={results[filterFor].columns.map((c) => c.name)}
          limit={results[filterFor].limit || p.rowLimit}
          onClose={() => setFilterFor(null)}
          onApply={(w) => reload(filterFor, { where: w })}
        />
      )}
      {!p.hideEditor && !p.hideResults && (
        <Splitter dir="row" value={editorH} min={60} onChange={setEditorH} />
      )}
      {!p.hideResults && (
        <div className="results">
          <div className="tabs small">
            {tabs.map(([k, label]) => (
              <button
                key={k}
                className={
                  'tab' +
                  (tab === k ? ' active' : '') +
                  (k === 'messages' && hasError ? ' error' : '')
                }
                onClick={() => setTab(k)}
              >
                <span className="tab-n">{label.split(' ')[0]}</span>{' '}
                {label.split(' ').slice(1).join(' ')}
              </button>
            ))}
            {running && (
              <span className="running">
                Executing… <button onClick={() => window.api.cancel(p.sessionId)}>Stop</button>
              </span>
            )}
          </div>
          <div className="result-body">
            {/* kept mounted while hidden so unsaved edits survive switching tabs */}
            {results.map((r, i) => (
              <div
                key={r.id}
                className="tab-page"
                style={{ display: tab === `r${i}` ? 'flex' : 'none' }}
              >
                <DataGrid
                  sessionId={p.sessionId}
                  result={r}
                  source={sourceOf(r)}
                  view={view}
                  onView={setView}
                  onReload={() => reload(i)}
                  toolbar={
                    <ResultBar
                      r={r}
                      rows={r.rows.length}
                      onRerun={(o) => reload(i, o)}
                      onFilter={() => setFilterFor(i)}
                    />
                  }
                  onExport={() => p.onExport(r.orig, sourceOf(r)?.table ?? 'result')}
                  onExportColumn={(c) =>
                    // every row of the statement, not just the ones loaded here
                    p.onExport(
                      `SELECT ${quote(c)} FROM (\n${r.orig.replace(/;\s*$/, '')}\n) AS _r`,
                      c
                    )
                  }
                />
              </div>
            ))}
            {tab === 'messages' && (
              <pre className={'messages' + (hasError ? ' err' : '')}>{messages}</pre>
            )}
            <div className="tab-page" style={{ display: tab === 'data' ? 'flex' : 'none' }}>
              <TableData
                key={p.db + '.' + p.table}
                sessionId={p.sessionId}
                db={p.db}
                table={p.table}
                readOnly={p.readOnly}
                visible={p.visible && tab === 'data'}
                refreshKey={p.tableRefreshKey}
                view={view}
                onView={setView}
                filterOpen={filterOpen}
                onFilterOpen={setFilterOpen}
                onExport={(where) =>
                  p.onExport(
                    `SELECT * FROM ${quote(p.db)}.${quote(p.table)}${where.trim() ? ' WHERE ' + where : ''}`,
                    p.table
                  )
                }
                onExportColumn={(where, c) =>
                  p.onExport(
                    `SELECT ${quote(c)} FROM ${quote(p.db)}.${quote(p.table)}${where.trim() ? ' WHERE ' + where : ''}`,
                    c
                  )
                }
              />
            </div>
            {tab === 'info' && <InfoPane sessionId={p.sessionId} sel={p.sel} visible={p.visible} />}
            {tab === 'history' && (
              <div className="tab-page">
                <div className="grid-toolbar">
                  <button onClick={() => navigator.clipboard.writeText(historyText)}>
                    Copy History
                  </button>
                  <button onClick={p.onClearHistory}>Clear</button>
                  <input
                    placeholder="Search history…"
                    value={historyFilter}
                    onChange={(e) => setHistoryFilter(e.target.value)}
                  />
                  <label className="inline-check">
                    <input
                      type="checkbox"
                      checked={errorsOnly}
                      onChange={(e) => setErrorsOnly(e.target.checked)}
                    />{' '}
                    Errors only
                  </label>
                  <span className="muted">
                    {shownHistory.length} of {p.history.length} statement(s)
                  </span>
                </div>
                <div className="history-list">
                  {shownHistory.slice(0, 500).map((h, i) => (
                    <div
                      key={`${h.time.getTime()}-${i}`}
                      className={h.error ? 'history-row err' : 'history-row'}
                      title="Double-click to put this statement in the editor"
                      onDoubleClick={() => insertHistory(h.sql)}
                    >
                      <div className="history-meta">
                        {h.time.toLocaleString()}
                        {h.db && ` · ${h.db}`}
                        {h.ms !== undefined && ` · ${Math.round(h.ms)} ms`}
                        {h.error && ` · ${h.error.split('\n').pop()}`}
                      </div>
                      <pre className="history-sql">{h.sql}</pre>
                    </div>
                  ))}
                  {shownHistory.length > 500 && (
                    <div className="muted history-more">
                      Showing the newest 500. Narrow the search to see older ones.
                    </div>
                  )}
                  {!shownHistory.length && <div className="muted history-more">Nothing to show.</div>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
