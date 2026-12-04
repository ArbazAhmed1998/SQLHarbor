import { useEscape } from '../useEscape'
import { CloseX } from './CloseX'
import { askConfirm } from './Ask'
import { useEffect, useMemo, useState } from 'react'
import {
  BINARY_FLAG_TYPES,
  NO_LENGTH,
  alterTableSql,
  binaryCollation,
  createTableSql,
  emptyColumn,
  isBinaryColumn,
  type ColumnDef,
  type ForeignKeyDef,
  type IndexDef,
  type IndexKind,
  type TableDef
} from '../../../shared/ddl'
import type { ServerLists } from '../../../main/tools'
import { Modal } from './ToolDialogs'

export type DesignerTab = 'columns' | 'indexes' | 'fks' | 'advanced' | 'sql'

interface Props {
  sessionId: string
  db: string
  /** null = Create Table */
  table: string | null
  tab: DesignerTab
  /** runs statements, recording them in History; throws on the first error */
  exec: (statements: string[]) => Promise<void>
  onSaved: (name: string) => void
  onClose: () => void
}

// every MySQL data type, alphabetical like SQLyog's drop-down
const TYPES = (
  'bigint binary bit blob bool boolean char date datetime decimal double enum float geometry geometrycollection int integer json ' +
  'linestring longblob longtext mediumblob mediumint mediumtext multilinestring multipoint multipolygon numeric point polygon real ' +
  'set smallint text time timestamp tinyblob tinyint tinytext varbinary varchar year'
).split(' ')
const DEFAULTS = ['NULL', 'CURRENT_TIMESTAMP', 'CURRENT_TIMESTAMP(6)', '0', '1', "''"]
const METHODS = ['', 'BTREE', 'HASH']
const KINDS: IndexKind[] = ['PRIMARY', 'UNIQUE', 'INDEX', 'FULLTEXT', 'SPATIAL']
const RULES = ['', 'RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION']
const ROW_FORMATS = ['', 'DEFAULT', 'DYNAMIC', 'FIXED', 'COMPRESSED', 'REDUNDANT', 'COMPACT']

const list = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

function blankTable(db: string): TableDef {
  return {
    db,
    name: '',
    columns: [
      {
        ...emptyColumn(),
        name: 'id',
        type: 'int',
        length: '',
        notNull: true,
        autoIncrement: true
      }
    ],
    indexes: [{ origName: '', name: '', kind: 'PRIMARY', columns: ['id'], comment: '' }],
    foreignKeys: [],
    options: {
      engine: 'InnoDB',
      charset: '',
      collation: '',
      comment: '',
      autoIncrement: '',
      rowFormat: '',
      checksum: '',
      delayKeyWrite: '',
      avgRowLength: '',
      maxRows: '',
      minRows: ''
    }
  }
}

/** Drop-down of checkboxes: pick several columns, kept in the order they were ticked. */
function ColumnPicker(p: {
  all: string[]
  value: string[]
  onChange: (v: string[]) => void
}): React.JSX.Element {
  return (
    <details className="picker">
      <summary>{p.value.join(', ') || '(choose columns)'}</summary>
      <div className="picker-list">
        {p.all.map((c) => (
          <label key={c}>
            <input
              type="checkbox"
              checked={p.value.includes(c)}
              onChange={(e) =>
                p.onChange(e.target.checked ? [...p.value, c] : p.value.filter((x) => x !== c))
              }
            />{' '}
            {c}
          </label>
        ))}
      </div>
    </details>
  )
}

/** SQLyog's table designer: Columns / Indexes (F7) / Foreign Keys (F10) / Advanced / SQL Preview. */
export function TableDesigner(p: Props): React.JSX.Element {
  const [orig, setOrig] = useState<TableDef | null>(null)
  const [def, setDef] = useState<TableDef | null>(() =>
    p.table === null ? blankTable(p.db) : null
  )
  const [lists, setLists] = useState<ServerLists | null>(null)
  const [tables, setTables] = useState<string[]>([])
  // columns of the tables the foreign keys point at: "db.table" -> column names
  const [refCols, setRefCols] = useState<Record<string, string[]>>({})
  // tables of the other databases a foreign key may point into, and the list of databases
  const [refTables, setRefTables] = useState<Record<string, string[]>>({})
  const [databases, setDatabases] = useState<string[]>([])
  // the enum / set values editor: index of the column being edited
  const [valuesFor, setValuesFor] = useState<number | null>(null)
  const [valuesText, setValuesText] = useState('')
  const [tab, setTab] = useState<DesignerTab>(p.tab)
  const [cur, setCur] = useState(0)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [table, setTable] = useState(p.table)

  const { sessionId, db } = p
  useEffect(() => {
    window.api
      .serverLists(sessionId)
      .then(setLists)
      .catch(() => {})
    window.api
      .objects(sessionId, db)
      .then((o) => setTables(o.tables))
      .catch(() => {})
  }, [sessionId, db])

  useEffect(() => {
    if (table === null) return
    window.api
      .tableDef(sessionId, db, table)
      .then((d) => {
        setOrig(d)
        setDef(structuredClone(d))
      })
      .catch((e) => setMsg({ ok: false, text: e.message }))
  }, [sessionId, db, table])

  const sql = useMemo(() => {
    if (!def) return { text: '', statements: [] as string[], error: '' }
    try {
      const statements = orig ? alterTableSql(orig, def) : [createTableSql(def)]
      return { text: statements.map((s) => s + ';').join('\n\n'), statements, error: '' }
    } catch (e) {
      return { text: '', statements: [], error: (e as Error).message }
    }
  }, [orig, def])

  useEffect(() => {
    window.api
      .databases(sessionId)
      .then(setDatabases)
      .catch(() => {})
  }, [sessionId])
  const refDbs = (def?.foreignKeys ?? [])
    .map((f) => f.refDb || db)
    .filter((d) => d !== db)
    .join('|')
  useEffect(() => {
    for (const d of refDbs ? [...new Set(refDbs.split('|'))] : [])
      window.api
        .objects(sessionId, d)
        .then((o) => setRefTables((m) => ({ ...m, [d]: o.tables })))
        .catch(() => {})
  }, [refDbs, sessionId])

  // load the columns of every table a foreign key refers to
  const refKeys = (def?.foreignKeys ?? [])
    .filter((f) => f.refTable)
    .map((f) => `${f.refDb || db}.${f.refTable}`)
    .join('|')
  useEffect(() => {
    for (const key of refKeys ? refKeys.split('|') : []) {
      const [d, t] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)]
      window.api
        .columns(sessionId, d, t)
        .then((cols) => setRefCols((m) => (m[key] ? m : { ...m, [key]: cols.map((c) => c.name) })))
        .catch(() => {})
    }
  }, [refKeys, sessionId, db])

  // closing with an unsaved design asks first
  const close = async (): Promise<void> => {
    const dirty = orig
      ? sql.statements.length > 0
      : !!def && (def.name !== '' || def.columns.length > 1)
    if (dirty && !(await askConfirm('Discard the unsaved changes to this table design?'))) return
    p.onClose()
  }
  useEscape(close)

  if (!def)
    return (
      <div className="modal-back">
        {msg ? (
          <pre className="msg err">{msg.text}</pre>
        ) : (
          <div className="loading-card">Loading…</div>
        )}
      </div>
    )

  const update = (fn: (d: TableDef) => void): void => {
    const next = structuredClone(def)
    fn(next)
    setDef(next)
    setMsg(null)
  }
  const setCol = <K extends keyof ColumnDef>(i: number, k: K, v: ColumnDef[K]): void =>
    update((d) => {
      d.columns[i][k] = v
      if (k === 'type' && NO_LENGTH.test(String(v))) d.columns[i].length = ''
      if (k === 'name') {
        // keep index and FK column lists pointing at the renamed column
        const old = def.columns[i].name
        for (const ix of d.indexes)
          ix.columns = ix.columns.map((c) =>
            c.replace(
              new RegExp(`^${old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\(|$)`),
              String(v)
            )
          )
        for (const fk of d.foreignKeys)
          fk.columns = fk.columns.map((c) => (c === old ? String(v) : c))
      }
    })
  const pk = def.indexes.find((i) => i.kind === 'PRIMARY')
  const isPk = (name: string): boolean =>
    !!pk?.columns.some((c) => c.replace(/\(\d+\)$/, '') === name)
  const togglePk = (name: string): void =>
    update((d) => {
      let k = d.indexes.find((i) => i.kind === 'PRIMARY')
      if (!k) {
        k = { origName: '', name: '', kind: 'PRIMARY', columns: [], comment: '' }
        d.indexes.unshift(k)
      }
      k.columns = isPk(name)
        ? k.columns.filter((c) => c.replace(/\(\d+\)$/, '') !== name)
        : [...k.columns, name]
      if (!k.columns.length) d.indexes = d.indexes.filter((i) => i !== k)
      const c = d.columns.find((x) => x.name === name)
      if (c && isPk(name) === false) c.notNull = true
    })
  const moveCol = (i: number, dir: -1 | 1): void => {
    const j = i + dir
    if (j < 0 || j >= def.columns.length) return
    update((d) => {
      ;[d.columns[i], d.columns[j]] = [d.columns[j], d.columns[i]]
    })
    setCur(j)
  }

  const save = async (): Promise<void> => {
    if (sql.error) return setMsg({ ok: false, text: sql.error })
    if (!sql.statements.length) return setMsg({ ok: true, text: 'Nothing to change.' })
    const drops = sql.statements
      .flatMap((st) => [
        ...st.matchAll(/DROP (COLUMN|INDEX|PRIMARY KEY|FOREIGN KEY)\s*(`[^`]+`)?/gi)
      ])
      .map((m) => m[0])
    if (
      drops.length &&
      !(await askConfirm(
        `This permanently drops data or structure:\n\n${drops.join('\n')}\n\nContinue?`
      ))
    )
      return
    setBusy(true)
    try {
      await p.exec(sql.statements)
      const name = def.name
      setMsg({
        ok: true,
        text: orig ? 'Table altered successfully.' : 'Table created successfully.'
      })
      p.onSaved(name)
      // continue in Alter mode from the saved state
      const fresh = await window.api.tableDef(sessionId, db, name)
      setTable(name)
      setOrig(fresh)
      setDef(structuredClone(fresh))
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const collationsFor = (cs: string): string[] =>
    (lists?.collations ?? []).filter((c) => !cs || c.charset === cs).map((c) => c.name)
  const c = def.columns[cur]

  const tabBtn = (id: DesignerTab, label: string): React.JSX.Element => (
    <button key={id} className={tab === id ? 'tab active' : 'tab'} onClick={() => setTab(id)}>
      {label}
    </button>
  )

  return (
    <div className="modal-back">
      <div className="modal designer">
        <CloseX onClick={close} />
        <div className="modal-title">
          {orig ? `Alter Table: ${db}.${orig.name}` : `Create Table in ${db}`}
        </div>
        <div className="designer-head">
          <label>
            Table Name
            <input
              autoFocus={!orig}
              value={def.name}
              onChange={(e) => update((d) => void (d.name = e.target.value))}
            />
          </label>
          <label>
            Engine
            <select
              value={def.options.engine}
              onChange={(e) => update((d) => void (d.options.engine = e.target.value))}
            >
              <option value="">[default]</option>
              {(lists?.engines ?? [def.options.engine]).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Charset
            <select
              value={def.options.charset}
              onChange={(e) =>
                update((d) => {
                  d.options.charset = e.target.value
                  d.options.collation = ''
                })
              }
            >
              <option value="">[default]</option>
              {(lists?.charsets ?? []).map((x) => (
                <option key={x.name}>{x.name}</option>
              ))}
            </select>
          </label>
          <label>
            Collation
            <select
              value={def.options.collation}
              onChange={(e) => update((d) => void (d.options.collation = e.target.value))}
            >
              <option value="">[default]</option>
              {collationsFor(def.options.charset).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        </div>

        <datalist id="designer-defaults">
          {DEFAULTS.map((d) => (
            <option key={d} value={d} />
          ))}
        </datalist>
        <div className="tabs">
          {tabBtn('columns', '1 Columns')}
          {tabBtn('indexes', '2 Indexes')}
          {tabBtn('fks', '3 Foreign Keys')}
          {tabBtn('advanced', '4 Advanced')}
          {tabBtn('sql', '5 SQL Preview')}
        </div>

        <div className="designer-body">
          {tab === 'columns' && (
            <>
              <div className="grid-toolbar">
                <button
                  onClick={() => (
                    update((d) => void d.columns.push(emptyColumn())),
                    setCur(def.columns.length)
                  )}
                >
                  + Add
                </button>
                <button
                  onClick={() => update((d) => void d.columns.splice(cur, 0, emptyColumn()))}
                  title="Insert before the selected column"
                >
                  Insert
                </button>
                <button
                  disabled={!c}
                  onClick={() => {
                    update((d) => {
                      const name = d.columns[cur].name
                      d.columns.splice(cur, 1)
                      for (const ix of d.indexes)
                        ix.columns = ix.columns.filter((x) => x.replace(/\(\d+\)$/, '') !== name)
                      d.indexes = d.indexes.filter((ix) => ix.columns.length)
                    })
                    setCur(Math.max(0, cur - 1))
                  }}
                >
                  Delete
                </button>
                <button onClick={() => moveCol(cur, -1)}>▲</button>
                <button onClick={() => moveCol(cur, 1)}>▼</button>
              </div>
              <div className="designer-table">
                <table>
                  <thead>
                    <tr>
                      <th>Column Name</th>
                      <th>Data Type</th>
                      <th>Length</th>
                      <th>Default</th>
                      <th title="Primary key">PK?</th>
                      <th title="Not null">Not Null?</th>
                      <th>Unsigned?</th>
                      <th>Auto Incr?</th>
                      <th>Zerofill?</th>
                      <th title="Case and accent sensitive comparisons (the column gets the _bin collation of its charset)">Binary?</th>
                      <th>Comment</th>
                    </tr>
                  </thead>
                  <tbody>
                    {def.columns.map((col, i) => (
                      <tr
                        key={i}
                        className={i === cur ? 'cur' : ''}
                        onFocus={() => setCur(i)}
                        onMouseDown={() => setCur(i)}
                      >
                        <td>
                          <input
                            value={col.name}
                            onChange={(e) => setCol(i, 'name', e.target.value)}
                          />
                        </td>
                        <td>
                          <select
                            value={col.type}
                            onChange={(e) => setCol(i, 'type', e.target.value)}
                          >
                            {!TYPES.includes(col.type) && <option>{col.type}</option>}
                            {TYPES.map((t) => (
                              <option key={t}>{t}</option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            value={col.length}
                            onChange={(e) => setCol(i, 'length', e.target.value)}
                          />
                          {/^(enum|set)$/i.test(col.type) && (
                            <button
                              className="values-btn"
                              title="Edit the values, one per line"
                              onClick={() => {
                                setValuesText(
                                  [...col.length.matchAll(/'((?:[^']|'')*)'/g)]
                                    .map((m) => m[1].replace(/''/g, "'"))
                                    .join('\n')
                                )
                                setValuesFor(i)
                              }}
                            >
                              …
                            </button>
                          )}
                        </td>
                        <td>
                          <input
                            list="designer-defaults"
                            value={col.default}
                            placeholder={col.generated ? '(generated)' : ''}
                            disabled={!!col.generated}
                            onChange={(e) => setCol(i, 'default', e.target.value)}
                          />
                        </td>
                        <td className="chk">
                          <input
                            type="checkbox"
                            checked={isPk(col.name)}
                            onChange={() => togglePk(col.name)}
                          />
                        </td>
                        <td className="chk">
                          <input
                            type="checkbox"
                            checked={col.notNull}
                            onChange={(e) => setCol(i, 'notNull', e.target.checked)}
                          />
                        </td>
                        <td className="chk">
                          <input
                            type="checkbox"
                            checked={col.unsigned}
                            onChange={(e) => setCol(i, 'unsigned', e.target.checked)}
                          />
                        </td>
                        <td className="chk">
                          <input
                            type="checkbox"
                            checked={col.autoIncrement}
                            onChange={(e) => setCol(i, 'autoIncrement', e.target.checked)}
                          />
                        </td>
                        <td className="chk">
                          <input
                            type="checkbox"
                            checked={col.zerofill}
                            onChange={(e) => setCol(i, 'zerofill', e.target.checked)}
                          />
                        </td>
                        <td className="chk">
                          <input
                            type="checkbox"
                            checked={isBinaryColumn(col, def.options)}
                            disabled={!BINARY_FLAG_TYPES.test(col.type.trim()) || !lists}
                            onChange={(e) =>
                              lists &&
                              setCol(i, 'collation', binaryCollation(col, def.options, lists, e.target.checked))
                            }
                          />
                        </td>
                        <td>
                          <input
                            value={col.comment}
                            onChange={(e) => setCol(i, 'comment', e.target.value)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {c && (
                <div className="designer-detail form">
                  <b>{c.name || '(new column)'}</b>
                  <label>
                    Charset
                    <select
                      value={c.charset}
                      onChange={(e) =>
                        update((d) => {
                          d.columns[cur].charset = e.target.value
                          d.columns[cur].collation = ''
                        })
                      }
                    >
                      <option value="">[table default]</option>
                      {(lists?.charsets ?? []).map((x) => (
                        <option key={x.name}>{x.name}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Collation
                    <select
                      value={c.collation}
                      onChange={(e) => setCol(cur, 'collation', e.target.value)}
                    >
                      <option value="">[default]</option>
                      {collationsFor(c.charset || def.options.charset).map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    On Update
                    <input
                      value={c.onUpdate}
                      placeholder="e.g. CURRENT_TIMESTAMP"
                      onChange={(e) => setCol(cur, 'onUpdate', e.target.value)}
                    />
                  </label>
                  <label>
                    Generated As
                    <input
                      value={c.generated}
                      placeholder="expression (virtual column)"
                      onChange={(e) => setCol(cur, 'generated', e.target.value)}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={c.stored}
                      disabled={!c.generated}
                      onChange={(e) => setCol(cur, 'stored', e.target.checked)}
                    />{' '}
                    Stored
                  </label>
                </div>
              )}
            </>
          )}

          {tab === 'indexes' && (
            <>
              <div className="grid-toolbar">
                <button
                  onClick={() =>
                    update(
                      (d) =>
                        void d.indexes.push({
                          origName: '',
                          name: `ix_${d.indexes.length + 1}`,
                          kind: 'INDEX',
                          columns: [],
                          comment: ''
                        } satisfies IndexDef)
                    )
                  }
                >
                  + Add Index
                </button>
                <span className="muted">
                  Columns: comma separated; a prefix length as name(10).
                </span>
              </div>
              <div className="designer-table">
                <table>
                  <thead>
                    <tr>
                      <th>Index Name</th>
                      <th>Type</th>
                      <th>Index Type</th>
                      <th>Columns</th>
                      <th>Comment</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {def.indexes.map((ix, i) => (
                      <tr key={i}>
                        <td>
                          <input
                            value={ix.kind === 'PRIMARY' ? 'PRIMARY' : ix.name}
                            disabled={ix.kind === 'PRIMARY'}
                            onChange={(e) =>
                              update((d) => void (d.indexes[i].name = e.target.value))
                            }
                          />
                        </td>
                        <td>
                          <select
                            value={ix.kind}
                            onChange={(e) =>
                              update((d) => void (d.indexes[i].kind = e.target.value as IndexKind))
                            }
                          >
                            {KINDS.map((k) => (
                              <option key={k}>{k}</option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <select
                            value={ix.method ?? ''}
                            disabled={ix.kind === 'FULLTEXT' || ix.kind === 'SPATIAL'}
                            onChange={(e) =>
                              update((d) => void (d.indexes[i].method = e.target.value))
                            }
                          >
                            {METHODS.map((m) => (
                              <option key={m} value={m}>
                                {m || '[default]'}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            list="designer-cols"
                            value={ix.columns.join(', ')}
                            onChange={(e) =>
                              update((d) => void (d.indexes[i].columns = list(e.target.value)))
                            }
                          />
                        </td>
                        <td>
                          <input
                            value={ix.comment}
                            onChange={(e) =>
                              update((d) => void (d.indexes[i].comment = e.target.value))
                            }
                          />
                        </td>
                        <td>
                          <button onClick={() => update((d) => void d.indexes.splice(i, 1))}>
                            ✕
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <datalist id="designer-cols">
                  {def.columns.map((x) => (
                    <option key={x.name} value={x.name} />
                  ))}
                </datalist>
              </div>
            </>
          )}

          {tab === 'fks' && (
            <>
              <div className="grid-toolbar">
                <button
                  onClick={() =>
                    update(
                      (d) =>
                        void d.foreignKeys.push({
                          origName: '',
                          name: `fk_${d.name || 'table'}_${d.foreignKeys.length + 1}`,
                          columns: [],
                          refDb: db,
                          refTable: '',
                          refColumns: [],
                          onDelete: '',
                          onUpdate: ''
                        } satisfies ForeignKeyDef)
                    )
                  }
                >
                  + Add Foreign Key
                </button>
                <span className="muted">
                  Columns: comma separated, in the same order on both sides.
                </span>
              </div>
              <div className="designer-table">
                <table>
                  <thead>
                    <tr>
                      <th>Constraint Name</th>
                      <th>Source Columns</th>
                      <th>Referenced Table</th>
                      <th>Referenced Columns</th>
                      <th>On Delete</th>
                      <th>On Update</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {def.foreignKeys.map((fk, i) => (
                      <tr key={i}>
                        <td>
                          <input
                            value={fk.name}
                            onChange={(e) =>
                              update((d) => void (d.foreignKeys[i].name = e.target.value))
                            }
                          />
                        </td>
                        <td>
                          <ColumnPicker
                            all={def.columns.map((c) => c.name).filter(Boolean)}
                            value={fk.columns}
                            onChange={(v) => update((d) => void (d.foreignKeys[i].columns = v))}
                          />
                        </td>
                        <td>
                          <select
                            value={fk.refDb || db}
                            title="Referenced database"
                            onChange={(e) =>
                              update((d) => {
                                d.foreignKeys[i].refDb = e.target.value
                                d.foreignKeys[i].refTable = ''
                                d.foreignKeys[i].refColumns = []
                              })
                            }
                          >
                            {[...new Set([db, fk.refDb || db, ...databases])].map((d) => (
                              <option key={d}>{d}</option>
                            ))}
                          </select>
                          <select
                            value={fk.refTable}
                            title="Referenced table"
                            onChange={(e) =>
                              update((d) => {
                                d.foreignKeys[i].refTable = e.target.value
                                d.foreignKeys[i].refColumns = []
                              })
                            }
                          >
                            <option value="">(choose a table)</option>
                            {fk.refTable &&
                              !(refTables[fk.refDb || db] ?? tables).includes(fk.refTable) && (
                                <option value={fk.refTable}>{fk.refTable}</option>
                              )}
                            {(
                              refTables[fk.refDb || db] ??
                              (fk.refDb && fk.refDb !== db ? [] : tables)
                            ).map((t) => (
                              <option key={t}>{t}</option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <ColumnPicker
                            all={refCols[`${fk.refDb || db}.${fk.refTable}`] ?? fk.refColumns}
                            value={fk.refColumns}
                            onChange={(v) => update((d) => void (d.foreignKeys[i].refColumns = v))}
                          />
                        </td>
                        {(['onDelete', 'onUpdate'] as const).map((k) => (
                          <td key={k}>
                            <select
                              value={fk[k]}
                              onChange={(e) =>
                                update((d) => void (d.foreignKeys[i][k] = e.target.value))
                              }
                            >
                              {RULES.map((r) => (
                                <option key={r} value={r}>
                                  {r || '[default]'}
                                </option>
                              ))}
                            </select>
                          </td>
                        ))}
                        <td>
                          <button onClick={() => update((d) => void d.foreignKeys.splice(i, 1))}>
                            ✕
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <datalist id="designer-tables">
                  {tables.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>
            </>
          )}

          {tab === 'advanced' && (
            <div className="form designer-advanced">
              <label className="row">
                <span>Comment</span>
                <input
                  value={def.options.comment}
                  onChange={(e) => update((d) => void (d.options.comment = e.target.value))}
                />
              </label>
              <label className="row">
                <span>Auto Increment</span>
                <input
                  value={def.options.autoIncrement}
                  onChange={(e) =>
                    update(
                      (d) => void (d.options.autoIncrement = e.target.value.replace(/\D/g, ''))
                    )
                  }
                />
              </label>
              <label className="row">
                <span>Row Format</span>
                <select
                  value={def.options.rowFormat}
                  onChange={(e) => update((d) => void (d.options.rowFormat = e.target.value))}
                >
                  {ROW_FORMATS.map((r) => (
                    <option key={r} value={r}>
                      {r || '[default]'}
                    </option>
                  ))}
                </select>
              </label>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={def.options.checksum === '1'}
                  onChange={(e) =>
                    update((d) => void (d.options.checksum = e.target.checked ? '1' : ''))
                  }
                />{' '}
                Checksum
              </label>
              <label className="row check">
                <span />
                <input
                  type="checkbox"
                  checked={def.options.delayKeyWrite === '1'}
                  onChange={(e) =>
                    update((d) => void (d.options.delayKeyWrite = e.target.checked ? '1' : ''))
                  }
                />{' '}
                Delay key write
              </label>
              {(
                [
                  ['avgRowLength', 'Avg row length'],
                  ['maxRows', 'Maximum rows'],
                  ['minRows', 'Minimum rows']
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="row">
                  <span>{label}</span>
                  <input
                    value={def.options[k] ?? ''}
                    onChange={(e) =>
                      update((d) => void (d.options[k] = e.target.value.replace(/\D/g, '')))
                    }
                  />
                </label>
              ))}
            </div>
          )}

          {tab === 'sql' && (
            <pre className="designer-sql">{sql.error || sql.text || '/* no changes */'}</pre>
          )}
        </div>

        {msg && <pre className={'msg ' + (msg.ok ? 'ok' : 'err')}>{msg.text}</pre>}
        <div className="modal-buttons">
          <span className="muted">
            {sql.error ? '⚠ ' + sql.error : `${sql.statements.length} statement(s) to run`}
          </span>
          <span className="spacer" />
          <button className="primary" disabled={busy || !!sql.error} onClick={save}>
            {orig ? 'Alter Table' : 'Create Table'}
          </button>
          <button
            disabled={busy || !orig}
            onClick={() => (setDef(structuredClone(orig!)), setMsg(null))}
          >
            Revert
          </button>
          <button onClick={close}>Close</button>
        </div>
      </div>
      {valuesFor !== null && (
        <Modal
          title={`Values of ${def.columns[valuesFor]?.name ?? ''}`}
          className="small-dialog"
          onClose={() => setValuesFor(null)}
        >
          <div className="muted">One value per line.</div>
          <textarea
            autoFocus
            rows={10}
            value={valuesText}
            onChange={(e) => setValuesText(e.target.value)}
          />
          <div className="modal-buttons">
            <span className="spacer" />
            <button
              className="primary"
              onClick={() => {
                const list = valuesText
                  .split('\n')
                  .map((v) => v.trim())
                  .filter(Boolean)
                  .map((v) => `'${v.replace(/'/g, "''")}'`)
                setCol(valuesFor, 'length', list.join(','))
                setValuesFor(null)
              }}
            >
              OK
            </button>
            <button onClick={() => setValuesFor(null)}>Cancel</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
