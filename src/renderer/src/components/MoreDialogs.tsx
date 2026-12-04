import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_CSV_READ } from '../../../shared/csv'
import { CONDITIONS, filterWhere, type FilterRow } from '../../../shared/filter'
import { DB_PRIVS, GLOBAL_PRIVS, dbPattern, userSql, type UserDef } from '../../../shared/users'
import type { ColumnInfo, ResultSet } from '../../../shared/types'
import type { CsvImportOptions, ScriptResult } from '../../../main/tools'
import { DEFAULT_PREFS, setPrefs, usePrefs, type Prefs } from '../prefs'
import { ask, askConfirm } from './Ask'
import { Checklist, Modal, useProgress } from './ToolDialogs'

type Exec = (statements: string[]) => Promise<void>
const unescape = (s: string): string => s.replace(/\\t/g, '\t')
const escape = (s: string): string => s.replace(/\t/g, '\\t')

// ---------- Import CSV Data (Ctrl+Shift+M) ----------

export function ImportCsvDialog(p: {
  sessionId: string
  db: string
  table: string
  onDone: () => void
  onClose: () => void
}): React.JSX.Element {
  const [cols, setCols] = useState<ColumnInfo[]>([])
  // table columns in the order of the file's fields
  const [chosen, setChosen] = useState<string[]>([])
  const [o, setO] = useState<Omit<CsvImportOptions, 'columns'>>({
    ...DEFAULT_CSV_READ,
    mode: 'insert',
    bulk: 500
  })
  const [file, setFile] = useState('')
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const progress = useProgress(busy)

  const { sessionId, db, table } = p
  useEffect(() => {
    window.api
      .columns(sessionId, db, table)
      .then((c) => {
        setCols(c)
        setChosen(c.map((x) => x.name))
      })
      .catch((e) => setMsg({ ok: false, text: e.message }))
  }, [sessionId, db, table])

  const browse = async (): Promise<void> => {
    const f = await window.api.openAny('CSV file', 'csv')
    if (!f) return
    setFile(f)
    const text = await window.api.readText(f).catch(() => '')
    setPreview(text.split(/\r?\n/).slice(0, 6).join('\n'))
  }
  const move = (i: number, d: -1 | 1): void => {
    const j = i + d
    if (j < 0 || j >= chosen.length) return
    const next = [...chosen]
    ;[next[i], next[j]] = [next[j], next[i]]
    setChosen(next)
  }
  const run = async (): Promise<void> => {
    if (!file) return setMsg({ ok: false, text: 'Choose a CSV file.' })
    setBusy(true)
    setMsg(null)
    try {
      const n = await window.api.importCsv(sessionId, db, table, file, { ...o, columns: chosen })
      setMsg({ ok: true, text: `${n} row(s) imported into ${db}.${table}` })
      p.onDone()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`Import CSV Data: ${db}.${table}`} className="wide-dialog" onClose={p.onClose}>
      <label className="row file-row">
        File
        <input
          value={file}
          placeholder="Choose a .csv file…"
          onChange={(e) => setFile(e.target.value)}
        />
        <button onClick={browse}>…</button>
      </label>
      {preview && <pre className="tool-output">{preview}</pre>}
      <div className="split">
        <div className="col">
          <b>Columns, in the file&apos;s field order</b>
          <div className="field-list">
            {chosen.map((c, i) => (
              <div key={c} className="csv-col">
                <span>{i + 1}.</span> {c}
                <span className="spacer" />
                <button onClick={() => move(i, -1)}>▲</button>
                <button onClick={() => move(i, 1)}>▼</button>
                <button onClick={() => setChosen(chosen.filter((x) => x !== c))}>✕</button>
              </div>
            ))}
          </div>
          {cols.some((c) => !chosen.includes(c.name)) && (
            <select
              value=""
              onChange={(e) => e.target.value && setChosen([...chosen, e.target.value])}
            >
              <option value="">+ add column…</option>
              {cols
                .filter((c) => !chosen.includes(c.name))
                .map((c) => (
                  <option key={c.name}>{c.name}</option>
                ))}
            </select>
          )}
        </div>
        <div className="col form">
          <label className="row">
            <span>Fields terminated by</span>
            <input
              value={escape(o.delimiter)}
              onChange={(e) => setO({ ...o, delimiter: unescape(e.target.value) })}
            />
          </label>
          <label className="row">
            <span>Fields enclosed by</span>
            <input
              value={o.enclose}
              maxLength={1}
              onChange={(e) => setO({ ...o, enclose: e.target.value })}
            />
          </label>
          <label className="row">
            <span>Escaped by</span>
            <input
              value={o.escape}
              maxLength={1}
              onChange={(e) => setO({ ...o, escape: e.target.value })}
            />
          </label>
          <label className="row">
            <span>Ignore first lines</span>
            <input
              type="number"
              min={0}
              value={o.skipLines}
              onChange={(e) => setO({ ...o, skipLines: Math.max(0, Number(e.target.value)) })}
            />
          </label>
          <label className="row check">
            <span />
            <input
              type="checkbox"
              checked={o.emptyAsNull}
              onChange={(e) => setO({ ...o, emptyAsNull: e.target.checked })}
            />{' '}
            Empty fields as NULL
          </label>
          <label className="row">
            <span>File encoding</span>
            <select value={o.encoding} onChange={(e) => setO({ ...o, encoding: e.target.value })}>
              <option value="utf-8">UTF-8</option>
              <option value="windows-1252">Western (Windows-1252 / latin1)</option>
              <option value="utf-16le">UTF-16</option>
              <option value="windows-1250">Central European (Windows-1250)</option>
              <option value="windows-1251">Cyrillic (Windows-1251)</option>
              <option value="shift_jis">Japanese (Shift-JIS)</option>
              <option value="gbk">Chinese (GBK)</option>
            </select>
          </label>
          <label className="row">
            <span>On duplicate key</span>
            <select
              value={o.mode}
              onChange={(e) => setO({ ...o, mode: e.target.value as CsvImportOptions['mode'] })}
            >
              <option value="insert">Stop with an error</option>
              <option value="ignore">Skip the row (IGNORE)</option>
              <option value="replace">Replace the row (REPLACE)</option>
            </select>
          </label>
        </div>
      </div>
      {(msg || progress) && (
        <pre className={'msg ' + (msg && !msg.ok ? 'err' : 'ok')}>{msg?.text ?? progress}</pre>
      )}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" disabled={busy || !chosen.length} onClick={run}>
          {busy ? 'Importing…' : 'Import'}
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- Copy Database / Table(s) To Different Host/Database ----------

export interface Target {
  sessionId: string
  label: string
}

export function CopyDbDialog(p: {
  sessionId: string
  db: string
  tables?: string[]
  targets: Target[]
  onClose: () => void
}): React.JSX.Element {
  const [tables, setTables] = useState<string[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState(p.targets[0]?.sessionId ?? p.sessionId)
  const [dbs, setDbs] = useState<string[]>([])
  const [dstDb, setDstDb] = useState(p.db)
  const [mode, setMode] = useState<'both' | 'structure'>('both')
  const [o, setO] = useState({
    continueOnError: false,
    views: !p.tables,
    procedures: !p.tables,
    functions: !p.tables,
    triggers: true,
    events: !p.tables,
    drop: true
  })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const progress = useProgress(busy)

  const { sessionId, db, tables: preset } = p
  useEffect(() => {
    window.api
      .objects(sessionId, db)
      .then((ob) => {
        setTables(ob.tables)
        setChecked(new Set(preset?.length ? preset : ob.tables))
      })
      .catch((e) => setMsg({ ok: false, text: e.message }))
  }, [sessionId, db, preset])
  useEffect(() => {
    window.api
      .databases(target)
      .then((l) => {
        setDbs(l)
        // the target server's own list: keep the source's name if it has it there, else offer a new one
        setDstDb((cur) => (l.includes(cur) ? cur : l.includes(db) ? db : cur))
      })
      .catch(() => setDbs([]))
  }, [target, db])

  const flag = (k: keyof typeof o, label: string): React.JSX.Element => (
    <label>
      <input
        type="checkbox"
        checked={o[k]}
        onChange={(e) => setO({ ...o, [k]: e.target.checked })}
      />{' '}
      {label}
    </label>
  )
  const run = async (): Promise<void> => {
    if (!dstDb.trim()) return setMsg({ ok: false, text: 'Enter the target database.' })
    if (target === sessionId && dstDb === db)
      return setMsg({ ok: false, text: 'Source and target are the same database.' })
    setBusy(true)
    setMsg(null)
    try {
      const r: ScriptResult = await window.api.copyDatabase(sessionId, db, target, dstDb.trim(), {
        ...o,
        tables: tables.filter((t) => checked.has(t)),
        structure: true,
        data: mode === 'both',
        createDb: false,
        useDb: false,
        bulk: 500
      })
      // SQLyog's "Show Summary": what ran, what failed
      const summary = `${r.executed} of ${r.total} statement(s) ran on the target, ${r.errors.length} error(s).`
      setMsg(
        r.errors.length
          ? {
              ok: false,
              text:
                summary +
                '\n\n' +
                r.errors
                  .slice(0, 8)
                  .map((e) => `#${e.index}: ${e.error}\n  ${e.sql.slice(0, 120)}`)
                  .join('\n\n') +
                (r.errors.length > 8 ? `\n\n… and ${r.errors.length - 8} more` : '')
            }
          : { ok: true, text: summary }
      )
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Copy ${p.tables ? 'Table(s)' : 'Database'} To Different Host/Database`}
      className="wide-dialog"
      onClose={p.onClose}
    >
      <div className="muted">
        Source: <b>{db}</b>. To copy to another server, open a connection to it first (Ctrl+M).
      </div>
      <div className="split">
        <div className="col">
          <b>Tables</b>
          <Checklist items={tables} checked={checked} onChange={setChecked} />
        </div>
        <div className="col">
          <b>Target</b>
          <label>
            Connection{' '}
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {p.targets.map((t) => (
                <option key={t.sessionId} value={t.sessionId}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Database{' '}
            <select
              value={dbs.includes(dstDb) ? dstDb : ''}
              onChange={(e) => setDstDb(e.target.value)}
            >
              {dbs.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
              <option value="">New database…</option>
            </select>
          </label>
          {!dbs.includes(dstDb) && (
            <input
              placeholder="Name of the new database"
              value={dstDb}
              onChange={(e) => setDstDb(e.target.value)}
            />
          )}
          <b>Copy</b>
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
          {flag('views', 'Views')}
          {flag('procedures', 'Stored procedures')}
          {flag('functions', 'Functions')}
          {flag('triggers', 'Triggers')}
          {flag('events', 'Events')}
          {flag('drop', 'Drop target objects if they exist')}
          {flag('continueOnError', 'Continue after an error and list every error at the end')}
        </div>
      </div>
      {(msg || progress) && (
        <pre className={'msg ' + (msg && !msg.ok ? 'err' : 'ok')}>{msg?.text ?? progress}</pre>
      )}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" disabled={busy || !checked.size} onClick={run}>
          {busy ? 'Copying…' : 'Copy'}
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- User Manager (Ctrl+U) ----------

export function UserManagerDialog(p: {
  sessionId: string
  databases: string[]
  exec: Exec
  onClose: () => void
}): React.JSX.Element {
  const [users, setUsers] = useState<{ user: string; host: string }[]>([])
  const [orig, setOrig] = useState<UserDef | null>(null)
  const [def, setDef] = useState<UserDef | null>(null)
  const [dbSel, setDbSel] = useState('')
  const [retype, setRetype] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const { sessionId } = p
  const reload = useCallback(
    () =>
      window.api
        .listUsers(sessionId)
        .then(setUsers)
        .catch((e) => setMsg({ ok: false, text: 'Cannot read mysql.user: ' + e.message })),
    [sessionId]
  )
  useEffect(() => void reload(), [reload])

  const pick = async (user: string, host: string): Promise<void> => {
    try {
      const d = await window.api.userDef(sessionId, user, host)
      setOrig(d)
      setDef(structuredClone(d))
      setDbSel(Object.keys(d.dbs)[0] ?? '')
      setRetype('')
      setMsg(null)
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
  }
  const addUser = (): void => {
    setOrig(null)
    setDef({ user: '', host: '%', password: '', global: [], dbs: {} })
    setDbSel('')
    setMsg(null)
  }
  const save = async (): Promise<void> => {
    if (!def) return
    if (def.password !== retype)
      return setMsg({ ok: false, text: 'The two passwords do not match.' })
    try {
      const stmts = userSql(orig, def)
      if (!stmts.length) return setMsg({ ok: true, text: 'Nothing to change.' })
      await p.exec(stmts)
      setMsg({ ok: true, text: orig ? 'User updated.' : 'User created.' })
      await reload()
      await pick(def.user, def.host.trim() || '%')
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
  }
  const drop = async (): Promise<void> => {
    if (!orig || !(await askConfirm(`Drop user '${orig.user}'@'${orig.host}'?`))) return
    try {
      await p.exec([
        `DROP USER '${orig.user.replace(/'/g, "\\'")}'@'${orig.host.replace(/'/g, "\\'")}'`
      ])
      setOrig(null)
      setDef(null)
      await reload()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
  }
  const addDb = async (): Promise<void> => {
    const name = await ask('Database to grant on (an exact name)', p.databases[0] ?? '')
    if (!name || !def) return
    const pattern = dbPattern(name)
    setDef({ ...def, dbs: { ...def.dbs, [pattern]: def.dbs[pattern] ?? [] } })
    setDbSel(pattern)
  }

  const privBoxes = (
    all: string[],
    have: string[],
    set: (v: string[]) => void
  ): React.JSX.Element => (
    <div className="priv-grid">
      <label className="all">
        <input
          type="checkbox"
          checked={have.length === all.length}
          onChange={(e) => set(e.target.checked ? [...all] : [])}
        />{' '}
        All privileges
      </label>
      {all.map((pr) => (
        <label key={pr}>
          <input
            type="checkbox"
            checked={have.includes(pr)}
            onChange={(e) => set(e.target.checked ? [...have, pr] : have.filter((x) => x !== pr))}
          />{' '}
          {pr}
        </label>
      ))}
    </div>
  )

  return (
    <Modal title="User Manager" className="designer" onClose={p.onClose}>
      <div className="split users">
        <div className="field-list user-list">
          {users.map((u) => (
            <div
              key={u.user + '@' + u.host}
              className={orig?.user === u.user && orig.host === u.host ? 'cur' : ''}
              onMouseDown={() => pick(u.user, u.host)}
            >
              {u.user}@{u.host}
            </div>
          ))}
        </div>
        <div className="col">
          {!def ? (
            <div className="muted">Select a user, or add one.</div>
          ) : (
            <>
              <div className="designer-head">
                <label>
                  User{' '}
                  <input
                    value={def.user}
                    onChange={(e) => setDef({ ...def, user: e.target.value })}
                  />
                </label>
                <label>
                  Host{' '}
                  <input
                    value={def.host}
                    onChange={(e) => setDef({ ...def, host: e.target.value })}
                  />
                </label>
                <label>
                  {orig ? 'New password' : 'Password'}{' '}
                  <input
                    type="password"
                    value={def.password}
                    placeholder={orig ? '(unchanged)' : ''}
                    onChange={(e) => setDef({ ...def, password: e.target.value })}
                  />
                </label>
                <label>
                  Retype password{' '}
                  <input
                    type="password"
                    value={retype}
                    onChange={(e) => setRetype(e.target.value)}
                  />
                </label>
              </div>
              <b>Resource limits (0 = unlimited)</b>
              <div className="designer-head">
                {(
                  [
                    ['queries', 'Queries / hour'],
                    ['updates', 'Updates / hour'],
                    ['connections', 'Connections / hour'],
                    ['userConnections', 'Simultaneous connections']
                  ] as const
                ).map(([k, label]) => (
                  <label key={k}>
                    {label}{' '}
                    <input
                      className="small-num"
                      value={def.limits?.[k] ?? '0'}
                      onChange={(e) =>
                        setDef({
                          ...def,
                          limits: {
                            queries: '0',
                            updates: '0',
                            connections: '0',
                            userConnections: '0',
                            ...def.limits,
                            [k]: e.target.value.replace(/\D/g, '')
                          }
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <b>Global privileges (*.*)</b>
              {privBoxes(GLOBAL_PRIVS, def.global, (v) => setDef({ ...def, global: v }))}
              <b>
                Database privileges{' '}
                <select value={dbSel} onChange={(e) => setDbSel(e.target.value)}>
                  {Object.keys(def.dbs).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>{' '}
                <button onClick={addDb}>+ Database</button>
              </b>
              {dbSel in def.dbs &&
                privBoxes(DB_PRIVS, def.dbs[dbSel], (v) =>
                  setDef({ ...def, dbs: { ...def.dbs, [dbSel]: v } })
                )}
            </>
          )}
        </div>
      </div>
      {msg && <pre className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.text}</pre>}
      <div className="modal-buttons">
        <button onClick={addUser}>Add User…</button>
        <button disabled={!orig} onClick={drop}>
          Drop User
        </button>
        <span className="spacer" />
        <button className="primary" disabled={!def} onClick={save}>
          {orig ? 'Save Changes' : 'Create'}
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- Processlist / Status / Variables ----------

export type ServerTab = 'processlist' | 'status' | 'variables'

export function ServerDialog(p: {
  sessionId: string
  tab: ServerTab
  exec: Exec
  onClose: () => void
}): React.JSX.Element {
  const [tab, setTab] = useState(p.tab)
  const [scope, setScope] = useState<'GLOBAL' | 'SESSION'>('GLOBAL')
  const [filter, setFilter] = useState('')
  const [data, setData] = useState<ResultSet | null>(null)
  const [error, setError] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const [run, setRun] = useState(0)

  const { sessionId } = p
  useEffect(() => {
    const sql =
      tab === 'processlist'
        ? 'SHOW FULL PROCESSLIST'
        : `SHOW ${scope} ${tab === 'status' ? 'STATUS' : 'VARIABLES'}`
    window.api
      .query(sessionId, sql)
      .then((r) => {
        setData(r.results[0] as ResultSet)
        setError('')
      })
      .catch((e) => setError(e.message))
  }, [sessionId, tab, scope, run])

  const f = filter.toLowerCase()
  const rows = (data?.rows ?? []).filter(
    (r) =>
      !f ||
      r.some((v) =>
        String(v ?? '')
          .toLowerCase()
          .includes(f)
      )
  )
  const kill = async (): Promise<void> => {
    if (!sel || !(await askConfirm(`Kill connection ${sel}?`))) return
    try {
      await p.exec([`KILL ${Number(sel)}`])
      setRun((x) => x + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Modal title="Server" className="designer" onClose={p.onClose}>
      <div className="tabs">
        {(['processlist', 'status', 'variables'] as ServerTab[]).map((t) => (
          <button key={t} className={tab === t ? 'tab active' : 'tab'} onClick={() => setTab(t)}>
            {{ processlist: 'Processlist', status: 'Status', variables: 'Variables' }[t]}
          </button>
        ))}
      </div>
      <div className="grid-toolbar">
        <button onClick={() => setRun((x) => x + 1)}>⟳ Refresh</button>
        {tab === 'processlist' ? (
          <button disabled={!sel} onClick={kill}>
            Kill Process
          </button>
        ) : (
          <select value={scope} onChange={(e) => setScope(e.target.value as 'GLOBAL' | 'SESSION')}>
            <option>GLOBAL</option>
            <option>SESSION</option>
          </select>
        )}
        <input
          className="grid-filter"
          placeholder="Filter…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="muted">{rows.length} row(s)</span>
      </div>
      {error && <pre className="msg err">{error}</pre>}
      <div className="designer-table">
        <table>
          <thead>
            <tr>
              {data?.columns.map((c) => (
                <th key={c.name}>{c.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr
                key={i}
                className={tab === 'processlist' && sel === String(r[0]) ? 'cur' : ''}
                onMouseDown={() => setSel(String(r[0]))}
              >
                {r.map((v, j) => (
                  <td key={j} className="cell">
                    {v === null ? <span className="muted">(NULL)</span> : String(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  )
}

// ---------- Flush (Ctrl+Alt+F) ----------

const FLUSH = [
  'HOSTS',
  'LOGS',
  'PRIVILEGES',
  'STATUS',
  'TABLES',
  'TABLES WITH READ LOCK',
  'USER_RESOURCES',
  'OPTIMIZER_COSTS'
]

export function FlushDialog(p: { exec: Exec; onClose: () => void }): React.JSX.Element {
  const [checked, setChecked] = useState<Set<string>>(new Set(['PRIVILEGES']))
  const [noBinlog, setNoBinlog] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const run = async (): Promise<void> => {
    try {
      const opts = FLUSH.filter((f) => checked.has(f))
      await p.exec(opts.map((o) => `FLUSH ${noBinlog ? 'NO_WRITE_TO_BINLOG ' : ''}${o}`))
      setMsg({ ok: true, text: 'Flushed: ' + opts.join(', ') })
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
  }
  return (
    <Modal title="Flush" className="small-dialog" onClose={p.onClose}>
      <Checklist items={FLUSH} checked={checked} onChange={setChecked} />
      <label>
        <input type="checkbox" checked={noBinlog} onChange={(e) => setNoBinlog(e.target.checked)} />{' '}
        Use NO_WRITE_TO_BINLOG
      </label>
      {checked.has('TABLES WITH READ LOCK') && (
        <div className="warn">
          TABLES WITH READ LOCK keeps tables locked until you run UNLOCK TABLES.
        </div>
      )}
      {msg && <pre className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.text}</pre>}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" disabled={!checked.size} onClick={run}>
          Flush
        </button>
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- Insert Templates (Ctrl+Shift+T) ----------

const SQL_TEMPLATES: [string, string][] = [
  [
    'ALTER DATABASE',
    'ALTER DATABASE db_name\n    CHARACTER SET = utf8mb4\n    COLLATE = utf8mb4_0900_ai_ci;'
  ],
  ['ALTER EVENT', 'ALTER EVENT event_name\n    ON SCHEDULE EVERY 1 DAY\n    ENABLE;'],
  ['ALTER TABLE', 'ALTER TABLE tbl_name\n    ADD COLUMN col_name INT NULL AFTER other_col;'],
  ['ALTER VIEW', 'ALTER VIEW view_name AS\n    SELECT * FROM tbl_name;'],
  ['ANALYZE TABLE', 'ANALYZE TABLE tbl_name;'],
  ['CALL', 'CALL sp_name(params);'],
  ['CHECK TABLE', 'CHECK TABLE tbl_name EXTENDED;'],
  [
    'CREATE DATABASE',
    'CREATE DATABASE IF NOT EXISTS db_name\n    CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;'
  ],
  ['CREATE INDEX', 'CREATE INDEX index_name ON tbl_name (col_name);'],
  [
    'CREATE TABLE',
    'CREATE TABLE tbl_name (\n    id INT NOT NULL AUTO_INCREMENT,\n    name VARCHAR(255) NOT NULL,\n    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,\n    PRIMARY KEY (id)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;'
  ],
  ['CREATE USER', "CREATE USER 'user'@'%' IDENTIFIED BY 'password';"],
  ['DELETE', 'DELETE FROM tbl_name\nWHERE condition;'],
  ['DESCRIBE', 'DESCRIBE tbl_name;'],
  ['DROP TABLE', 'DROP TABLE IF EXISTS tbl_name;'],
  ['EXPLAIN', 'EXPLAIN FORMAT=TREE\nSELECT * FROM tbl_name WHERE condition;'],
  ['GRANT', "GRANT SELECT, INSERT, UPDATE, DELETE ON db_name.* TO 'user'@'%';"],
  ['INSERT', 'INSERT INTO tbl_name (col1, col2)\nVALUES (val1, val2);'],
  [
    'INSERT ... ON DUPLICATE KEY UPDATE',
    'INSERT INTO tbl_name (id, col1)\nVALUES (1, val1)\nON DUPLICATE KEY UPDATE col1 = VALUES(col1);'
  ],
  [
    'LOAD DATA',
    "LOAD DATA LOCAL INFILE 'file.csv'\nINTO TABLE tbl_name\nFIELDS TERMINATED BY ',' ENCLOSED BY '\"'\nLINES TERMINATED BY '\\n'\nIGNORE 1 LINES;"
  ],
  ['OPTIMIZE TABLE', 'OPTIMIZE TABLE tbl_name;'],
  ['RENAME TABLE', 'RENAME TABLE old_name TO new_name;'],
  ['REVOKE', "REVOKE INSERT ON db_name.* FROM 'user'@'%';"],
  ['SELECT', 'SELECT col1, col2\nFROM tbl_name\nWHERE condition\nORDER BY col1\nLIMIT 0, 1000;'],
  [
    'SELECT ... JOIN',
    'SELECT a.*, b.*\nFROM tbl_a a\nINNER JOIN tbl_b b ON b.a_id = a.id\nWHERE condition;'
  ],
  ['SHOW CREATE TABLE', 'SHOW CREATE TABLE tbl_name;'],
  ['SHOW GRANTS', "SHOW GRANTS FOR 'user'@'%';"],
  ['TRUNCATE TABLE', 'TRUNCATE TABLE tbl_name;'],
  ['UPDATE', 'UPDATE tbl_name\nSET col1 = val1\nWHERE condition;'],
  ['WITH (CTE)', 'WITH cte AS (\n    SELECT * FROM tbl_name\n)\nSELECT * FROM cte;']
]

export function TemplatesDialog(p: {
  onInsert: (sql: string) => void
  onClose: () => void
}): React.JSX.Element {
  const [cur, setCur] = useState(0)
  const insert = (): void => {
    p.onInsert(SQL_TEMPLATES[cur][1])
    p.onClose()
  }
  return (
    <Modal title="Select a template to insert" className="wide-dialog" onClose={p.onClose}>
      <div className="split">
        <div
          className="field-list reorder"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setCur((c) => Math.min(SQL_TEMPLATES.length - 1, c + 1))
            else if (e.key === 'ArrowUp') setCur((c) => Math.max(0, c - 1))
            else if (e.key === 'Enter') insert()
          }}
        >
          {SQL_TEMPLATES.map(([name], i) => (
            <div
              key={name}
              className={i === cur ? 'cur' : ''}
              onMouseDown={() => setCur(i)}
              onDoubleClick={insert}
            >
              {name}
            </div>
          ))}
        </div>
        <pre className="tool-output">{SQL_TEMPLATES[cur][1]}</pre>
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" onClick={insert}>
          Insert
        </button>
        <button onClick={p.onClose}>Cancel</button>
      </div>
    </Modal>
  )
}

// ---------- Favorites (Ctrl+Shift+F adds, Organize Favorites edits) ----------

export interface Favorite {
  name: string
  sql: string
}

export function OrganizeFavoritesDialog(p: {
  favorites: Favorite[]
  onChange: (f: Favorite[]) => void
  onClose: () => void
}): React.JSX.Element {
  const [cur, setCur] = useState(0)
  const f = p.favorites[cur]
  return (
    <Modal title="Organize Favorites" className="wide-dialog" onClose={p.onClose}>
      <div className="split">
        <div className="field-list reorder">
          {p.favorites.map((x, i) => (
            <div key={i} className={i === cur ? 'cur' : ''} onMouseDown={() => setCur(i)}>
              {x.name}
            </div>
          ))}
          {!p.favorites.length && (
            <span className="muted">No favorites yet (Ctrl+Shift+F adds the current query).</span>
          )}
        </div>
        {f && (
          <div className="col">
            <input
              value={f.name}
              onChange={(e) =>
                p.onChange(
                  p.favorites.map((x, i) => (i === cur ? { ...x, name: e.target.value } : x))
                )
              }
            />
            <textarea
              rows={12}
              value={f.sql}
              onChange={(e) =>
                p.onChange(
                  p.favorites.map((x, i) => (i === cur ? { ...x, sql: e.target.value } : x))
                )
              }
            />
          </div>
        )}
      </div>
      <div className="modal-buttons">
        <button
          disabled={!f}
          onClick={() => {
            p.onChange(p.favorites.filter((_, i) => i !== cur))
            setCur(Math.max(0, cur - 1))
          }}
        >
          Delete
        </button>
        <span className="spacer" />
        <button onClick={p.onClose}>Close</button>
      </div>
    </Modal>
  )
}

// ---------- Preferences ----------

export function PreferencesDialog(p: { onClose: () => void }): React.JSX.Element {
  const saved = usePrefs()
  const [o, setO] = useState<Prefs>(saved)
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]): void => setO({ ...o, [k]: v })
  const num = (
    k: 'editorFontSize' | 'gridFontSize' | 'rowLimit' | 'tabSize',
    min: number,
    max: number
  ): React.JSX.Element => (
    <input
      type="number"
      min={min}
      max={max}
      value={o[k]}
      onChange={(e) => set(k, Math.min(max, Math.max(min, Number(e.target.value) || min)))}
    />
  )
  return (
    <Modal title="Preferences" className="small-dialog" onClose={p.onClose}>
      <div className="form">
        <b>General</b>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.restoreSession}
            onChange={(e) => set('restoreSession', e.target.checked)}
          />{' '}
          Restore the last session on startup
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.pasteOnDoubleClick}
            onChange={(e) => set('pasteOnDoubleClick', e.target.checked)}
          />{' '}
          Paste object name in editor on double-click
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.searchSuggestions}
            onChange={(e) => set('searchSuggestions', e.target.checked)}
          />{' '}
          Show suggestions under the Object Browser search box
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.saveHistory}
            onChange={(e) => set('saveHistory', e.target.checked)}
          />{' '}
          Remember query history between sessions (statements with passwords are never saved)
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.swapF5F9}
            onChange={(e) => set('swapF5F9', e.target.checked)}
          />{' '}
          Switch F5 and F9 functionalities (F5 executes, F9 refreshes)
        </label>
        <label className="row">
          <span>Theme</span>
          <select value={o.theme} onChange={(e) => set('theme', e.target.value as Prefs['theme'])}>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="system">Same as Windows</option>
          </select>
        </label>
        <b>Editor</b>
        <label className="row">
          <span>Font</span>
          <input value={o.editorFont} onChange={(e) => set('editorFont', e.target.value)} />
        </label>
        <label className="row">
          <span>Font size</span>
          {num('editorFontSize', 8, 32)}
        </label>
        <label className="row">
          <span>Tab size</span>
          {num('tabSize', 1, 16)}
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.wordWrap}
            onChange={(e) => set('wordWrap', e.target.checked)}
          />{' '}
          Word wrap
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.haltOnError}
            onChange={(e) => set('haltOnError', e.target.checked)}
          />{' '}
          Stop at the first error when running several queries
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.showWarnings}
            onChange={(e) => set('showWarnings', e.target.checked)}
          />{' '}
          Show warnings in the Messages tab
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.autocomplete}
            onChange={(e) => set('autocomplete', e.target.checked)}
          />{' '}
          Autocomplete while typing
        </label>
        <label className="row check">
          <span />
          <input
            type="checkbox"
            checked={o.autoUpper}
            onChange={(e) => set('autoUpper', e.target.checked)}
          />{' '}
          Capitalise SQL keywords while typing
        </label>
        <label className="row">
          <span>Format keywords as</span>
          <select
            value={o.keywordCase}
            onChange={(e) => set('keywordCase', e.target.value as Prefs['keywordCase'])}
          >
            <option value="upper">UPPER CASE</option>
            <option value="lower">lower case</option>
            <option value="preserve">as typed</option>
          </select>
        </label>
        <b>Results</b>
        <label className="row">
          <span>Grid font size</span>
          {num('gridFontSize', 8, 24)}
        </label>
        <label className="row">
          <span>Default row limit</span>
          {num('rowLimit', 1, 1000000)}
        </label>
      </div>
      <div className="modal-buttons">
        <button onClick={() => setO(DEFAULT_PREFS)}>Restore Defaults</button>
        <span className="spacer" />
        <button
          className="primary"
          onClick={() => {
            setPrefs(o)
            p.onClose()
          }}
        >
          OK
        </button>
        <button onClick={p.onClose}>Cancel</button>
      </div>
    </Modal>
  )
}

// ---------- Change Object Browser Color ----------

const BROWSER_COLORS = [
  '#ffffff',
  '#f4cccc',
  '#fce5cd',
  '#fff2cc',
  '#d9ead3',
  '#d0e0e3',
  '#cfe2f3',
  '#d9d2e9'
]

/** Tints the Object Browser and the connection tab of this connection (saved with the connection). */
export function BrowserColorDialog(p: {
  color: string
  onPick: (color: string) => void
  onClose: () => void
}): React.JSX.Element {
  return (
    <Modal title="Change Object Browser Color" className="small-dialog" onClose={p.onClose}>
      <div className="colors">
        {BROWSER_COLORS.map((c) => (
          <button
            key={c}
            className={'swatch' + (p.color === c ? ' on' : '')}
            style={{ background: c }}
            aria-label={'Color ' + c}
            onClick={() => p.onPick(c)}
          />
        ))}
        <label title="Any color">
          <input type="color" value={p.color} onChange={(e) => p.onPick(e.target.value)} />
        </label>
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="primary" onClick={p.onClose}>
          Close
        </button>
      </div>
    </Modal>
  )
}

// ---------- Custom Filter (Ctrl+Shift+B) ----------

export function CustomFilterDialog(p: {
  db: string
  table: string
  columns: string[]
  limit: number
  /** text shown after FROM in the SQL preview (default: `db`.`table`) */
  from?: string
  onApply: (where: string) => void
  onClose: () => void
}): React.JSX.Element {
  const blank = (): FilterRow => ({ field: '', condition: '=', value: '' })
  const [rows, setRows] = useState<FilterRow[]>(() => [
    { ...blank(), field: p.columns[0] ?? '' },
    blank(),
    blank(),
    blank(),
    blank()
  ])
  const [preview, setPreview] = useState(true)
  const where = filterWhere(rows)
  const set = (i: number, patch: Partial<FilterRow>): void =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const apply = (): void => {
    p.onApply(where)
    p.onClose()
  }
  return (
    <Modal title="Custom Filter" className="filter-dialog" onClose={p.onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          apply()
        }}
      >
        <div className="filter-grid">
          <b>Field Name</b>
          <b>Condition</b>
          <b>Value</b>
          {rows.map((r, i) => (
            <FilterRowEditor
              key={i}
              row={r}
              columns={p.columns}
              onChange={(patch) => set(i, patch)}
              first={i === 0}
            />
          ))}
        </div>
        <div className="modal-buttons">
          <button type="button" className="link" onClick={() => setPreview(!preview)}>
            {preview ? 'Hide SQL Preview' : 'Show SQL Preview'}
          </button>
          <span className="spacer" />
          <button className="primary" type="submit">
            OK
          </button>
          <button type="button" onClick={p.onClose}>
            Cancel
          </button>
        </div>
        {preview && (
          <pre className="tool-output">
            {`SELECT * FROM ${p.from ?? `\`${p.db}\`.\`${p.table}\``}${where ? `\n WHERE ${where}` : ''} LIMIT 0, ${p.limit};`}
          </pre>
        )}
      </form>
    </Modal>
  )
}

function FilterRowEditor(p: {
  row: FilterRow
  columns: string[]
  first: boolean
  onChange: (patch: Partial<FilterRow>) => void
}): React.JSX.Element {
  const noValue = p.row.condition === 'IS NULL' || p.row.condition === 'IS NOT NULL'
  return (
    <>
      <select value={p.row.field} onChange={(e) => p.onChange({ field: e.target.value })}>
        <option value=""></option>
        {p.columns.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      <select value={p.row.condition} onChange={(e) => p.onChange({ condition: e.target.value })}>
        {CONDITIONS.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      <input
        autoFocus={p.first}
        value={noValue ? '' : p.row.value}
        disabled={noValue}
        placeholder={p.row.condition === 'IN' || p.row.condition === 'BETWEEN' ? 'a, b' : ''}
        onChange={(e) => p.onChange({ value: e.target.value })}
      />
    </>
  )
}
