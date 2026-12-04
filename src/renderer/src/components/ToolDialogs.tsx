import { useEffect, useRef, useState } from 'react'
import { alterTableSql, q, type TableDef } from '../../../shared/ddl'
import {
  DEFAULT_EXPORT,
  EXTENSIONS,
  type ExportFormat,
  type ExportOptions
} from '../../../shared/exportFormat'
import type { DumpOptions, ScriptResult, ServerLists } from '../../../main/tools'
import type { ResultSet } from '../../../shared/types'
import { toTextTable } from '../gridFormat'
import { useEscape } from '../useEscape'
import { CloseX } from './CloseX'

type Exec = (statements: string[]) => Promise<void>

export function Modal(p: {
  title: string
  className?: string
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element {
  useEscape(p.onClose)
  return (
    <div className="modal-back">
      <div className={'modal ' + (p.className ?? '')}>
        <CloseX onClick={p.onClose} />
        <div className="modal-title">{p.title}</div>
        {p.children}
      </div>
    </div>
  )
}

/** Live progress text from the main process while `busy`. */
// eslint-disable-next-line react-refresh/only-export-components
export function useProgress(busy: boolean): string {
  const [text, setText] = useState('')
  useEffect(() => {
    if (!busy) return
    return window.api.onProgress(setText)
  }, [busy])
  return busy ? text : ''
}

export function Checklist(p: {
  items: string[]
  checked: Set<string>
  onChange: (s: Set<string>) => void
}): React.JSX.Element {
  const list = useRef<HTMLDivElement>(null)
  // a long list opens with the pre-selected table(s) in view, not hidden below the scroll
  useEffect(() => {
    list.current?.querySelector('input:checked')?.scrollIntoView({ block: 'nearest' })
  }, [p.items.length]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={p.items.length > 0 && p.checked.size === p.items.length}
          onChange={(e) => p.onChange(new Set(e.target.checked ? p.items : []))}
        />{' '}
        Select all
      </label>
      <div className="field-list" ref={list}>
        {p.items.map((t) => (
          <label key={t}>
            <input
              type="checkbox"
              checked={p.checked.has(t)}
              onChange={() => {
                const s = new Set(p.checked)
                if (s.has(t)) s.delete(t)
                else s.add(t)
                p.onChange(s)
              }}
            />{' '}
            {t}
          </label>
        ))}
      </div>
    </>
  )
}

// ---------- Create / Alter Database (Ctrl+D / F6) ----------

export function DatabaseDialog(p: {
  sessionId: string
  /** null = create */
  db: string | null
  exec: Exec
  onDone: (db: string) => void
  onClose: () => void
}): React.JSX.Element {
  const [name, setName] = useState(p.db ?? '')
  const [lists, setLists] = useState<ServerLists | null>(null)
  const [charset, setCharset] = useState('')
  const [collation, setCollation] = useState('')
  const [error, setError] = useState('')

  const { sessionId, db } = p
  useEffect(() => {
    window.api
      .serverLists(sessionId)
      .then(setLists)
      .catch(() => {})
    if (db)
      window.api
        .query(
          sessionId,
          `SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${db.replace(/'/g, "''")}'`
        )
        .then((r) => {
          const row = (r.results[0] as ResultSet).rows[0]
          if (row) {
            setCharset(String(row[0]))
            setCollation(String(row[1]))
          }
        })
        .catch(() => {})
  }, [sessionId, db])

  const save = async (): Promise<void> => {
    const opts = `${charset ? ' CHARACTER SET ' + charset : ''}${collation ? ' COLLATE ' + collation : ''}`
    try {
      if (p.db) {
        if (!opts) return p.onClose()
        await p.exec([`ALTER DATABASE ${q(p.db)}${opts}`])
      } else {
        if (!name.trim()) return setError('Enter a database name.')
        await p.exec([`CREATE DATABASE ${q(name.trim())}${opts}`])
      }
      p.onDone(p.db ?? name.trim())
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Modal
      title={p.db ? `Alter Database ${p.db}` : 'Create Database'}
      className="small-dialog"
      onClose={p.onClose}
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label className="row">
          <span>Database name</span>
          <input
            autoFocus
            value={name}
            disabled={!!p.db}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="row">
          <span>Charset</span>
          <select
            value={charset}
            onChange={(e) => {
              setCharset(e.target.value)
              setCollation('')
            }}
          >
            <option value="">[default]</option>
            {(lists?.charsets ?? []).map((c) => (
              <option key={c.name}>{c.name}</option>
            ))}
          </select>
        </label>
        <label className="row">
          <span>Collation</span>
          <select value={collation} onChange={(e) => setCollation(e.target.value)}>
            <option value="">[default]</option>
            {(lists?.collations ?? [])
              .filter((c) => !charset || c.charset === charset)
              .map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
          </select>
        </label>
        {error && <pre className="msg err">{error}</pre>}
        <div className="modal-buttons">
          <span className="spacer" />
          <button className="primary" type="submit">
            {p.db ? 'Alter' : 'Create'}
          </button>
          <button type="button" onClick={p.onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  )
}

// ---------- Table Diagnostics (Ctrl+Alt+T) ----------

const OPS = ['CHECK', 'OPTIMIZE', 'ANALYZE', 'REPAIR', 'CHECKSUM'] as const
const CHECK_OPTS = ['', 'QUICK', 'FAST', 'MEDIUM', 'EXTENDED', 'CHANGED']

export function DiagnosticsDialog(p: {
  sessionId: string
  db: string
  table: string
  exec: Exec
  onClose: () => void
}): React.JSX.Element {
  const [tables, setTables] = useState<string[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set(p.table ? [p.table] : []))
  const [op, setOp] = useState<(typeof OPS)[number]>('CHECK')
  const [opt, setOpt] = useState('')
  const [repairOpt, setRepairOpt] = useState('')
  // "Local": keep the statement out of the binary log (OPTIMIZE / ANALYZE / REPAIR)
  const [local_, setLocal] = useState(false)
  const [out, setOut] = useState('')
  const [busy, setBusy] = useState(false)

  const { sessionId, db } = p
  useEffect(() => {
    window.api
      .objects(sessionId, db)
      .then((o) => setTables(o.tables))
      .catch((e) => setOut(e.message))
  }, [sessionId, db])

  const run = async (): Promise<void> => {
    const list = tables.filter((t) => checked.has(t))
    if (!list.length) return setOut('Select at least one table.')
    setBusy(true)
    try {
      const local = local_ && op !== 'CHECK' && op !== 'CHECKSUM' ? 'NO_WRITE_TO_BINLOG ' : ''
      const tail =
        op === 'CHECK'
          ? opt
            ? ' ' + opt
            : ''
          : op === 'REPAIR' && repairOpt
            ? ' ' + repairOpt
            : ''
      const sql = `${op} ${local}TABLE ${list.map((t) => `${q(db)}.${q(t)}`).join(', ')}${tail}`
      const r = await window.api.query(sessionId, sql)
      const rs = r.results[0] as ResultSet
      setOut(
        sql +
          '\n\n' +
          toTextTable(
            rs.columns.map((c) => c.name),
            rs.rows
          )
      )
    } catch (e) {
      setOut((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`Table Diagnostics: ${db}`} className="wide-dialog" onClose={p.onClose}>
      <div className="split">
        <div className="col">
          <Checklist items={tables} checked={checked} onChange={setChecked} />
        </div>
        <div className="col">
          {OPS.map((o) => (
            <label key={o}>
              <input type="radio" checked={op === o} onChange={() => setOp(o)} />{' '}
              {o[0] + o.slice(1).toLowerCase()} Table
            </label>
          ))}
          <label>
            Repair option{' '}
            <select
              value={repairOpt}
              disabled={op !== 'REPAIR'}
              onChange={(e) => setRepairOpt(e.target.value)}
            >
              {['', 'QUICK', 'EXTENDED', 'USE_FRM'].map((o2) => (
                <option key={o2} value={o2}>
                  {o2 || '[none]'}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={local_}
              disabled={op === 'CHECK' || op === 'CHECKSUM'}
              onChange={(e) => setLocal(e.target.checked)}
            />{' '}
            Local (do not write to the binary log)
          </label>
          <label>
            Check option{' '}
            <select value={opt} disabled={op !== 'CHECK'} onChange={(e) => setOpt(e.target.value)}>
              {CHECK_OPTS.map((o) => (
                <option key={o} value={o}>
                  {o || '[none]'}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <pre className="tool-output">{out}</pre>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" disabled={busy} onClick={run}>
          {busy ? 'Running…' : 'Run'}
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- Reorder Column(s) (Ctrl+Alt+R) ----------

export function ReorderDialog(p: {
  sessionId: string
  db: string
  table: string
  exec: Exec
  onDone: () => void
  onClose: () => void
}): React.JSX.Element {
  const [orig, setOrig] = useState<TableDef | null>(null)
  const [order, setOrder] = useState<string[]>([])
  const [cur, setCur] = useState(0)
  const [error, setError] = useState('')

  const { sessionId, db, table } = p
  useEffect(() => {
    window.api
      .tableDef(sessionId, db, table)
      .then((d) => {
        setOrig(d)
        setOrder(d.columns.map((c) => c.name))
      })
      .catch((e) => setError(e.message))
  }, [sessionId, db, table])

  const move = (d: -1 | 1): void => {
    const j = cur + d
    if (j < 0 || j >= order.length) return
    const next = [...order]
    ;[next[cur], next[j]] = [next[j], next[cur]]
    setOrder(next)
    setCur(j)
  }
  const save = async (): Promise<void> => {
    if (!orig) return
    const after = { ...orig, columns: order.map((n) => orig.columns.find((c) => c.name === n)!) }
    try {
      const stmts = alterTableSql(orig, after)
      if (stmts.length) await p.exec(stmts)
      p.onDone()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Modal title={`Reorder Columns: ${db}.${table}`} className="small-dialog" onClose={p.onClose}>
      <div className="split">
        <div className="field-list reorder">
          {order.map((c, i) => (
            <div key={c} className={i === cur ? 'cur' : ''} onMouseDown={() => setCur(i)}>
              {c}
            </div>
          ))}
        </div>
        <div className="col">
          <button onClick={() => move(-1)}>▲ Up</button>
          <button onClick={() => move(1)}>▼ Down</button>
        </div>
      </div>
      {error && <pre className="msg err">{error}</pre>}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" onClick={save}>
          OK
        </button>
        <button onClick={p.onClose}>Cancel</button>
      </div>
    </Modal>
  )
}

// ---------- Export As (Ctrl+Alt+C table data, Ctrl+Shift+E result) ----------

const FORMATS: [ExportFormat, string][] = [
  ['csv', 'CSV'],
  ['json', 'JSON'],
  ['html', 'HTML'],
  ['xml', 'XML'],
  ['excel', 'Excel (.xlsx)'],
  ['fixed', 'Fixed-length text'],
  ['sql', 'SQL']
]

const unescape = (s: string): string =>
  s.replace(/\\t/g, '\t').replace(/\\r/g, '\r').replace(/\\n/g, '\n')
const escape = (s: string): string =>
  s.replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n')

export function ExportDialog(p: {
  sessionId: string
  /** the statement whose rows are exported (all rows, no LIMIT added) */
  sql: string
  /** table / file base name */
  name: string
  onClose: () => void
}): React.JSX.Element {
  const [o, setO] = useState<ExportOptions>(() => {
    let saved: Partial<ExportOptions> = {}
    try {
      saved = JSON.parse(localStorage.getItem('exportOptions') ?? '{}')
    } catch {
      // ignore broken saved options
    }
    return {
      ...DEFAULT_EXPORT,
      ...saved,
      sql: { ...DEFAULT_EXPORT.sql, ...saved.sql, table: p.name }
    }
  })
  const [file, setFile] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const progress = useProgress(busy)
  // the result's columns, so some of them can be left out
  const [cols, setCols] = useState<string[]>([])
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const { sessionId, sql } = p
  useEffect(() => {
    window.api
      .describeQuery(sessionId, sql)
      .then((d) => {
        setCols(d.columns)
        setChosen(new Set(d.columns))
      })
      .catch(() => {})
  }, [sessionId, sql])
  const csv = <K extends keyof ExportOptions['csv']>(k: K, v: ExportOptions['csv'][K]): void =>
    setO({ ...o, csv: { ...o.csv, [k]: v } })
  const browse = async (): Promise<string> => {
    const f = await window.api.saveAs(`${p.name}.${EXTENSIONS[o.format]}`, EXTENSIONS[o.format])
    if (f) setFile(f)
    return f
  }
  const run = async (): Promise<void> => {
    const target = file || (await browse())
    if (!target) return
    setBusy(true)
    setMsg(null)
    try {
      localStorage.setItem(
        'exportOptions',
        JSON.stringify({ format: o.format, csv: o.csv, sql: { bulk: o.sql.bulk } })
      )
      const all = chosen.size === cols.length
      const n = await window.api.exportQuery(
        p.sessionId,
        p.sql,
        {
          ...o,
          fields: all ? undefined : cols.filter((c) => chosen.has(c))
        },
        target
      )
      setMsg({ ok: true, text: `${n} row(s) exported to ${target}` })
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Export As" className="wide-dialog" onClose={p.onClose}>
      <div className="muted query-preview" title={p.sql}>
        {p.sql}
      </div>
      <div className="split">
        <div className="col">
          <b>Export format</b>
          {FORMATS.map(([f, label]) => (
            <label key={f}>
              <input
                type="radio"
                checked={o.format === f}
                onChange={() => {
                  setO({ ...o, format: f })
                  setFile('')
                }}
              />{' '}
              {label}
            </label>
          ))}
        </div>
        <div className="col form">
          {o.format === 'csv' && (
            <>
              <label className="row">
                <span>Fields terminated by</span>
                <input
                  value={escape(o.csv.delimiter)}
                  onChange={(e) => csv('delimiter', unescape(e.target.value))}
                />
              </label>
              <label className="row">
                <span>Fields enclosed by</span>
                <input
                  value={o.csv.enclose}
                  maxLength={1}
                  onChange={(e) => csv('enclose', e.target.value)}
                />
              </label>
              <label className="row">
                <span>Escaped by</span>
                <input
                  value={o.csv.escape}
                  maxLength={1}
                  onChange={(e) => csv('escape', e.target.value)}
                />
              </label>
              <label className="row">
                <span>Lines terminated by</span>
                <input
                  value={escape(o.csv.lineEnd)}
                  onChange={(e) => csv('lineEnd', unescape(e.target.value))}
                />
              </label>
              <label className="row">
                <span>Replace NULL by</span>
                <input value={o.csv.nullAs} onChange={(e) => csv('nullAs', e.target.value)} />
              </label>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={o.csv.header}
                  onChange={(e) => csv('header', e.target.checked)}
                />{' '}
                Add column names as first row
              </label>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={!!o.csv.optionally}
                  onChange={(e) => csv('optionally', e.target.checked)}
                />{' '}
                Optionally enclosed (only fields that need it)
              </label>
            </>
          )}
          {o.format === 'sql' && (
            <>
              <label className="row">
                <span>Table name in INSERTs</span>
                <input
                  value={o.sql.table}
                  onChange={(e) => setO({ ...o, sql: { ...o.sql, table: e.target.value } })}
                />
              </label>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={!!o.sql.structure}
                  onChange={(e) => setO({ ...o, sql: { ...o.sql, structure: e.target.checked } })}
                />{' '}
                Include table structure (DROP + CREATE TABLE)
              </label>
              <label className="row">
                <span>Rows per INSERT</span>
                <input
                  type="number"
                  min={1}
                  value={o.sql.bulk}
                  onChange={(e) =>
                    setO({ ...o, sql: { ...o.sql, bulk: Math.max(1, Number(e.target.value)) } })
                  }
                />
              </label>
            </>
          )}
          {o.format === 'excel' && (
            <div className="muted">
              Numbers and dates are stored as such, the first row holds the column names and stays in
              view. One sheet holds at most 1,048,575 rows; export as CSV for more.
            </div>
          )}
          {o.format === 'fixed' && (
            <>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={o.csv.header}
                  onChange={(e) => csv('header', e.target.checked)}
                />{' '}
                Add column names as first row
              </label>
              <div className="muted">
                Every column is as wide as its definition in the table (at most 255 characters); longer
                values are cut. Line breaks inside values become spaces.
              </div>
            </>
          )}
          {o.format !== 'csv' && o.format !== 'sql' && o.format !== 'fixed' && o.format !== 'excel' && (
            <div className="muted">No options for this format.</div>
          )}
        </div>
      </div>
      {cols.length > 1 && (
        <details className="fields-pick">
          <summary>
            Fields to export ({chosen.size} of {cols.length})
          </summary>
          <Checklist items={cols} checked={chosen} onChange={setChosen} />
        </details>
      )}
      <label className="row file-row">
        Export to file
        <input
          value={file}
          placeholder="Choose a file…"
          onChange={(e) => setFile(e.target.value)}
        />
        <button onClick={browse}>…</button>
      </label>
      {(msg || progress) && (
        <pre className={'msg ' + (msg && !msg.ok ? 'err' : 'ok')}>{msg?.text ?? progress}</pre>
      )}
      <div className="modal-buttons">
        {msg?.ok && <button onClick={() => window.api.openPath(file)}>Open File</button>}
        <span className="spacer" />
        <button className="primary" disabled={busy} onClick={run}>
          {busy ? 'Exporting…' : 'Export'}
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- Backup Database As SQL Dump (Ctrl+Alt+E) ----------

export function BackupDialog(p: {
  sessionId: string
  databases: string[]
  db: string
  /** preselected tables (Backup Table(s) As SQL Dump) */
  tables?: string[]
  onClose: () => void
}): React.JSX.Element {
  const [db, setDb] = useState(p.db || p.databases[0] || '')
  const [tables, setTables] = useState<string[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [mode, setMode] = useState<'both' | 'structure' | 'data'>('both')
  const [o, setO] = useState({
    views: true,
    procedures: true,
    functions: true,
    triggers: true,
    events: true,
    createDb: false,
    useDb: true,
    drop: true,
    singleTransaction: true,
    lockTables: false,
    flushLogs: false,
    bulk: 500
  })
  const [file, setFile] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const progress = useProgress(busy)

  const { sessionId, tables: preset } = p
  useEffect(() => {
    if (!db) return
    window.api
      .objects(sessionId, db)
      .then((ob) => {
        setTables(ob.tables)
        setChecked(new Set(preset?.length ? preset : ob.tables))
      })
      .catch((e) => setMsg({ ok: false, text: e.message }))
  }, [sessionId, db, preset])

  const flag = (k: keyof typeof o, label: string): React.JSX.Element => (
    <label>
      <input
        type="checkbox"
        checked={!!o[k]}
        onChange={(e) => setO({ ...o, [k]: e.target.checked })}
      />{' '}
      {label}
    </label>
  )
  const browse = async (): Promise<string> => {
    const f = await window.api.saveAs(`${db}.sql`, 'sql')
    if (f) setFile(f)
    return f
  }
  const run = async (): Promise<void> => {
    const target = file || (await browse())
    if (!target) return
    setBusy(true)
    setMsg(null)
    const opts: DumpOptions = {
      ...o,
      tables: tables.filter((t) => checked.has(t)),
      structure: mode !== 'data',
      data: mode !== 'structure'
    }
    try {
      await window.api.dump(sessionId, db, opts, target)
      setMsg({ ok: true, text: `Backup of ${db} written to ${target}` })
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Backup Database As SQL Dump" className="wide-dialog" onClose={p.onClose}>
      <label className="row">
        Database{' '}
        <select value={db} onChange={(e) => setDb(e.target.value)}>
          {p.databases.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      <div className="split">
        <div className="col">
          <b>Tables</b>
          <Checklist items={tables} checked={checked} onChange={setChecked} />
        </div>
        <div className="col">
          <b>Export</b>
          <label>
            <input type="radio" checked={mode === 'both'} onChange={() => setMode('both')} />{' '}
            Structure and data
          </label>
          <label>
            <input
              type="radio"
              checked={mode === 'structure'}
              onChange={() => setMode('structure')}
            />{' '}
            Structure only
          </label>
          <label>
            <input type="radio" checked={mode === 'data'} onChange={() => setMode('data')} /> Data
            only
          </label>
          <b>Objects</b>
          {flag('views', 'Views')}
          {flag('procedures', 'Stored procedures')}
          {flag('functions', 'Functions')}
          {flag('triggers', 'Triggers')}
          {flag('events', 'Events')}
          <b>Options</b>
          {flag('createDb', 'Include "CREATE DATABASE" statement')}
          {flag('useDb', 'Include "USE database" statement')}
          {flag('drop', 'Include "DROP" statement(s)')}
          {flag(
            'singleTransaction',
            'Single transaction (consistent snapshot of a live InnoDB database)'
          )}
          {flag(
            'lockTables',
            'Lock all tables for read while dumping (MyISAM; ignored with single transaction)'
          )}
          {flag('flushLogs', 'Flush logs before dump')}
          <label>
            Rows per INSERT{' '}
            <input
              className="small-num"
              type="number"
              min={1}
              value={o.bulk}
              onChange={(e) => setO({ ...o, bulk: Math.max(1, Number(e.target.value)) })}
            />
          </label>
        </div>
      </div>
      <label className="row file-row">
        Export to file
        <input
          value={file}
          placeholder="Choose a file…"
          onChange={(e) => setFile(e.target.value)}
        />
        <button onClick={browse}>…</button>
      </label>
      {(msg || progress) && (
        <pre className={'msg ' + (msg && !msg.ok ? 'err' : 'ok')}>{msg?.text ?? progress}</pre>
      )}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" disabled={busy || !db} onClick={run}>
          {busy ? 'Exporting…' : 'Export'}
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- Execute SQL Script (Ctrl+Shift+Q) ----------

export function RunScriptDialog(p: {
  sessionId: string
  db: string
  file?: string
  onDone: () => void
  onClose: () => void
}): React.JSX.Element {
  const [file, setFile] = useState(p.file ?? '')
  const [abort, setAbort] = useState(true)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<ScriptResult | null>(null)
  const [error, setError] = useState('')
  const progress = useProgress(busy)

  const browse = async (): Promise<void> => {
    const f = await window.api.openSql()
    if (f) setFile(f)
  }
  const run = async (): Promise<void> => {
    if (!file) return
    setBusy(true)
    setRes(null)
    setError('')
    try {
      setRes(await window.api.runScript(p.sessionId, file, abort))
      p.onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Execute SQL Script" className="wide-dialog" onClose={p.onClose}>
      <div className="muted">
        Runs in the current database: <b>{p.db || '(none)'}</b>
      </div>
      <label className="row file-row">
        File
        <input
          value={file}
          onChange={(e) => setFile(e.target.value)}
          placeholder="Choose a .sql file…"
        />
        <button onClick={browse}>…</button>
      </label>
      <label>
        <input type="checkbox" checked={abort} onChange={(e) => setAbort(e.target.checked)} /> Abort
        on error
      </label>
      {busy && <pre className="msg ok">{progress || 'Starting…'}</pre>}
      {error && <pre className="msg err">{error}</pre>}
      {res && (
        <pre className={'tool-output ' + (res.errors.length ? 'err' : '')}>
          {`${res.executed} of ${res.total} statement(s) executed, ${res.errors.length} error(s).\n\n` +
            res.errors.map((e) => `#${e.index}: ${e.error}\n  ${e.sql}`).join('\n\n')}
        </pre>
      )}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" disabled={busy || !file} onClick={run}>
          {busy ? 'Executing…' : 'Execute'}
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}
