import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  Cell,
  ColumnInfo,
  EditValue,
  ResultSet,
  RowChange,
  RowKey
} from '../../../shared/types'
import { display, toCsv, toInserts, toTextTable, toTsv } from '../gridFormat'
import { ContextMenu, type MenuItem, type MenuState } from './ContextMenu'
import { Grid, type Cursor } from './Grid'
import { askConfirm } from './Ask'
import { ValueEditor } from './ValueEditor'

export type ViewMode = 'grid' | 'text' | 'form'

interface Props {
  sessionId: string
  result: ResultSet
  /** the table the rows come from; editing is offered only when set */
  source: { db: string; table: string } | null
  view: ViewMode
  onView: (v: ViewMode) => void
  /** re-fetch the rows after a successful save */
  onReload: () => void
  /** shown at the start of the toolbar (e.g. Table Data's pager) */
  toolbar?: React.ReactNode
  /** Export All Rows As… */
  onExport?: () => void
  /** Export Column…: every row of this result column (not just the loaded ones) */
  onExportColumn?: (column: string) => void
  serverSort?: { col: string; dir: 'ASC' | 'DESC' } | null
  onServerSort?: (col: string) => void
  /** Table Data's quick filters: apply this WHERE text ('' clears the filter) */
  onQuickFilter?: (where: string) => void
}

interface Draft {
  rows: EditValue[][]
  /** values as loaded; null for rows added in the grid */
  orig: (Cell[] | null)[]
  /** "row:col" of edited cells */
  changed: Set<string>
  deleted: Set<number>
  /** rows saved by a batch that later failed: shown, but no longer editable */
  locked: Set<number>
}

// grids with unsaved edits, so running a query or paging can ask before throwing them away
const dirtyGrids = new Map<symbol, string>()
// eslint-disable-next-line react-refresh/only-export-components
export async function confirmDiscard(sessionId: string): Promise<boolean> {
  if (![...dirtyGrids.values()].includes(sessionId)) return true
  return askConfirm('The grid has unsaved changes. Discard them?')
}

const fresh = (r: ResultSet): Draft => ({
  // row arrays are shared with the result: an edit builds a new array for its row, never changes one in place
  rows: r.rows.slice(),
  orig: r.rows.slice(),
  changed: new Set(),
  deleted: new Set(),
  locked: new Set()
})

const same = (a: EditValue, b: EditValue): boolean =>
  a === b ||
  (typeof a === 'object' && typeof b === 'object'
    ? JSON.stringify(a) === JSON.stringify(b)
    : a !== null && b !== null && String(a) === String(b))

const BINARY = /blob|binary|^bit|geometry|point|linestring|polygon/i

export function DataGrid(p: Props): React.JSX.Element {
  const [draft, setDraft] = useState(() => fresh(p.result))
  const [info, setInfo] = useState<ColumnInfo[] | null>(null)
  const [cur, setCur] = useState<Cursor | null>(null)
  const [selRows, setSelRows] = useState<Set<number>>(new Set())
  const [order, setOrder] = useState<number[]>([])
  const [filter, setFilter] = useState('')
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [valueAt, setValueAt] = useState<Cursor | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [saving, setSaving] = useState(false)

  const { sessionId, source } = p
  useEffect(() => {
    if (!source) return
    window.api
      .columns(sessionId, source.db, source.table)
      .then(setInfo)
      .catch(() => setInfo(null))
  }, [sessionId, source])

  const names = useMemo(() => p.result.columns.map((c) => c.orgName || c.name), [p.result])
  // table column info for each result column (undefined when the column is computed / aliased away)
  const colInfo = useMemo(() => names.map((n) => info?.find((c) => c.name === n)), [names, info])
  const editable = !!source && !!info && colInfo.every(Boolean)
  const type = (c: number): string => colInfo[c]?.type ?? ''
  const isBinary = (c: number): boolean => BINARY.test(type(c))
  const isGenerated = (c: number): boolean => /GENERATED/i.test(colInfo[c]?.extra ?? '')

  // primary key, else a NOT NULL unique column, else none (every column + LIMIT 1, like SQLyog)
  const keyIdx = useMemo(() => {
    if (!info) return []
    const at = (n: string): number => names.indexOf(n)
    const pk = info.filter((c) => c.key === 'PRI').map((c) => at(c.name))
    if (pk.length && pk.every((i) => i >= 0)) return pk
    const uni = info.find((c) => c.key === 'UNI' && !c.nullable && at(c.name) >= 0)
    return uni ? [at(uni.name)] : []
  }, [info, names])

  const rowKey = (r: number): RowKey => {
    const orig = draft.orig[r]!
    const cols = keyIdx.length
      ? keyIdx
      : names.map((_, i) => i).filter((i) => !/^(json|float|double|real)/i.test(type(i)))
    const where: Record<string, EditValue> = {}
    for (const i of cols) {
      const v = orig[i]
      if (!isBinary(i)) where[names[i]] = v
      else if (v === null) where[names[i]] = null
      else if (typeof v === 'string' && /^0x[0-9a-f]*$/i.test(v))
        where[names[i]] = { hex: v.slice(2) }
      // longer binary values only exist as a "(Binary/Image) n B" preview and cannot be compared
    }
    return { where, limit1: !keyIdx.length }
  }

  // rows that will be inserted, updated or deleted
  const pending = useMemo(() => {
    // nothing edited, added or deleted: do not scan every row (a result can have hundreds of thousands)
    if (!draft.changed.size && !draft.deleted.size && draft.rows.length === p.result.rows.length)
      return 0
    return draft.rows.filter((_, r) => {
      if (draft.locked.has(r)) return false
      const isNew = draft.orig[r] === null
      if (draft.deleted.has(r)) return !isNew
      return isNew || names.some((_, c) => draft.changed.has(`${r}:${c}`))
    }).length
  }, [draft, names, p.result])
  const dirty = pending > 0
  useEffect(() => {
    if (!dirty) return
    const id = Symbol()
    dirtyGrids.set(id, sessionId)
    return () => {
      dirtyGrids.delete(id)
    }
  }, [dirty, sessionId])

  const setCell = (r: number, c: number, v: EditValue): void => {
    if (!editable || draft.locked.has(r) || isGenerated(c)) return
    setDraft((d) => {
      const rows = d.rows.map((x, i) => (i === r ? x.map((y, j) => (j === c ? v : y)) : x))
      const changed = new Set(d.changed)
      const orig = d.orig[r]
      if (orig && same(orig[c], v)) changed.delete(`${r}:${c}`)
      else changed.add(`${r}:${c}`)
      return { ...d, rows, changed }
    })
    setStatus(null)
  }

  const addRow = (copyFrom?: number): void => {
    if (!editable) return
    const row: EditValue[] = names.map((_, c) => {
      const src = copyFrom === undefined ? undefined : draft.rows[copyFrom][c]
      const auto = /auto_increment/i.test(colInfo[c]?.extra ?? '') || isGenerated(c)
      // previews of long binary values cannot be copied
      const preview = typeof src === 'string' && isBinary(c) && !/^0x/i.test(src)
      if (src === undefined || auto || preview) return { default: true }
      // binary values are shown as 0x…; send them back as bytes, not as that text
      if (typeof src === 'string' && isBinary(c) && /^0x[0-9a-f]*$/i.test(src))
        return { hex: src.slice(2) }
      return src
    })
    setDraft((d) => {
      const r = d.rows.length
      const changed = new Set(d.changed)
      row.forEach((v, c) => {
        if (!(typeof v === 'object' && v !== null && 'default' in v)) changed.add(`${r}:${c}`)
      })
      return { ...d, rows: [...d.rows, row], orig: [...d.orig, null], changed }
    })
    setCur({ row: draft.rows.length, col: 0 })
    setSelRows(new Set([draft.rows.length]))
  }

  const deleteRows = async (): Promise<void> => {
    const rows = [...selRows].filter((r) => !draft.locked.has(r))
    if (!editable || !rows.length) return
    if (!(await askConfirm(`Delete ${rows.length} row(s)? (applied when you Save)`))) return
    setDraft((d) => ({ ...d, deleted: new Set([...d.deleted, ...rows]) }))
  }

  const cancel = (): void => {
    setDraft(fresh(p.result))
    setStatus(null)
  }

  const save = async (): Promise<void> => {
    if (!source || !dirty || saving) return
    const changes: RowChange[] = []
    const rowsOf: number[] = []
    draft.rows.forEach((row, r) => {
      if (draft.locked.has(r)) return
      const cols = names.map((_, c) => c).filter((c) => draft.changed.has(`${r}:${c}`))
      const values = Object.fromEntries(cols.map((c) => [names[c], row[c]]))
      if (draft.orig[r] === null) {
        if (draft.deleted.has(r)) return
        changes.push({ type: 'insert', values })
      } else if (draft.deleted.has(r)) changes.push({ type: 'delete', key: rowKey(r) })
      else if (cols.length) changes.push({ type: 'update', key: rowKey(r), set: values })
      else return
      rowsOf.push(r)
    })
    if (!changes.length) return cancel()
    setSaving(true)
    try {
      const res = await window.api.applyChanges(sessionId, source.db, source.table, changes)
      if (!res.error) {
        setStatus({ ok: true, text: `${res.applied} row(s) saved` })
        p.onReload()
        return
      }
      // keep the rows that failed or were not reached editable; lock the ones already written
      const done = rowsOf.slice(0, res.applied)
      setDraft((d) => {
        const changed = new Set(
          [...d.changed].filter((k) => !done.includes(Number(k.split(':')[0])))
        )
        return { ...d, changed, locked: new Set([...d.locked, ...done]) }
      })
      setStatus({
        ok: false,
        text: `${res.applied} of ${changes.length} change(s) saved. Failed:\n${res.statements[res.applied]}\n${res.error}`
      })
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message })
    } finally {
      setSaving(false)
    }
  }

  const selected = (): number[] => order.filter((r) => selRows.has(r))
  const copyRows = (fmt: 'tsv' | 'tsvh' | 'csv' | 'sql'): void => {
    const rows = selected().map((r) => draft.rows[r])
    const cols = p.result.columns.map((c) => c.name)
    const text =
      fmt === 'csv'
        ? toCsv(cols, rows)
        : fmt === 'sql'
          ? toInserts(source?.table ?? p.result.columns[0]?.orgTable ?? 'table', names, rows)
          : toTsv(cols, rows, fmt === 'tsvh')
    navigator.clipboard.writeText(text)
  }

  /** the loaded rows' values of one column, one per line, in the order shown */
  const copyColumn = (col: number, header: boolean): void => {
    const lines = order.map((r) => {
      const v = draft.rows[r][col]
      return v === null ? '' : display(v)
    })
    navigator.clipboard.writeText((header ? [names[col], ...lines] : lines).join('\n'))
  }

  /** SQLyog's "Field = Value" / "Field Like Value%" / "Field Like %Value%" row filters */
  const quickFilters = (row: number | null, col: number | null): MenuItem[] => {
    if (row === null || col === null || !p.onQuickFilter) return []
    const v = draft.rows[row][col]
    const field = '`' + names[col].replace(/`/g, '``') + '`'
    const text = v === null || typeof v === 'object' ? null : String(v)
    const lit = (s: string): string => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
    const apply = (where: string) => () => p.onQuickFilter!(where)
    if (text === null)
      return [{ label: `Filter: ${names[col]} is NULL`, onClick: apply(`${field} IS NULL`) }]
    return [
      { label: 'Filter: Field = Value', onClick: apply(`${field} = ${lit(text)}`) },
      { label: 'Filter: Field <> Value', onClick: apply(`${field} <> ${lit(text)}`) },
      { label: 'Filter: Field Like Value%', onClick: apply(`${field} LIKE ${lit(text + '%')}`) },
      {
        label: 'Filter: Field Like %Value%',
        onClick: apply(`${field} LIKE ${lit('%' + text + '%')}`)
      }
    ]
  }

  const openMenu = (e: React.MouseEvent, row: number | null, col: number | null): void => {
    const canRow = editable && row !== null && !draft.locked.has(row)
    const canCell = canRow && col !== null && !isGenerated(col)
    const items: MenuItem[] = [
      {
        label: 'Open Value in Editor…',
        disabled: row === null || col === null,
        onClick: () => setValueAt({ row: row!, col: col! })
      },
      { label: 'Set NULL', disabled: !canCell, onClick: () => setCell(row!, col!, null) },
      {
        label: 'Set Default',
        disabled: !canCell,
        onClick: () => setCell(row!, col!, { default: true })
      },
      {
        label: 'Set to Empty String',
        disabled: !canCell || (col !== null && isBinary(col)),
        onClick: () => setCell(row!, col!, '')
      },
      'separator',
      { label: 'Add New Row', shortcut: 'Insert', disabled: !editable, onClick: () => addRow() },
      {
        label: 'Duplicate Current Row',
        disabled: !editable || row === null,
        onClick: () => addRow(row!)
      },
      {
        label: 'Delete Selected Row(s)',
        shortcut: 'Del',
        disabled: !canRow,
        onClick: deleteRows
      },
      'separator',
      {
        label: 'Copy Cell',
        disabled: row === null || col === null,
        onClick: () => {
          const v = draft.rows[row!][col!]
          navigator.clipboard.writeText(v === null ? '' : display(v))
        }
      },
      {
        label: 'Copy Selected Row(s)',
        shortcut: 'Ctrl+C',
        disabled: !selRows.size,
        onClick: () => copyRows('tsv')
      },
      {
        label: 'Copy Row(s) With Headers',
        disabled: !selRows.size,
        onClick: () => copyRows('tsvh')
      },
      { label: 'Copy Row(s) As CSV', disabled: !selRows.size, onClick: () => copyRows('csv') },
      {
        label: 'Copy Row(s) As SQL INSERT',
        disabled: !selRows.size,
        onClick: () => copyRows('sql')
      },
      ...(col === null
        ? []
        : ([
            'separator',
            {
              label: `Copy Column "${names[col]}"`,
              onClick: () => copyColumn(col, false)
            },
            { label: 'Copy Column With Header', onClick: () => copyColumn(col, true) },
            { label: 'Copy Column Name', onClick: () => navigator.clipboard.writeText(names[col]) },
            {
              label: 'Export Column…',
              disabled: !p.onExportColumn,
              onClick: () => p.onExportColumn!(p.result.columns[col].name)
            }
          ] as MenuItem[])),
      ...(p.onQuickFilter
        ? ([
            'separator',
            ...quickFilters(row, col),
            { label: 'Clear Filter', onClick: () => p.onQuickFilter!('') }
          ] as MenuItem[])
        : []),
      'separator',
      { label: 'Save Changes', shortcut: 'Ctrl+S', disabled: !dirty, onClick: save },
      { label: 'Cancel Changes', disabled: !dirty, onClick: cancel }
    ]
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      save()
    } else if (e.key === 'Insert' && editable && (e.target as HTMLElement).tagName !== 'INPUT') {
      e.preventDefault()
      addRow()
    }
  }

  const fetchFull = useCallback(() => {
    if (!valueAt || !source || !draft.orig[valueAt.row]) return Promise.resolve(null)
    return window.api.fetchCell(
      sessionId,
      source.db,
      source.table,
      names[valueAt.col],
      rowKey(valueAt.row)
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueAt])

  const rowClass = (r: number): string =>
    draft.deleted.has(r)
      ? 'deleted'
      : draft.locked.has(r)
        ? 'saved'
        : draft.orig[r] === null
          ? 'new'
          : ''

  const columns = p.result.columns.map((c) => c.name)
  const formRow = cur?.row ?? order[0]
  const formPos = formRow === undefined ? -1 : order.indexOf(formRow)
  const why = !source
    ? 'Result is read-only: it does not come from a single table.'
    : !info
      ? 'Loading table info…'
      : 'Result is read-only: some columns are computed or aliased.'

  return (
    <div className="data-grid" onKeyDown={onKey}>
      <div className="grid-toolbar">
        {p.toolbar}
        <span className="seg">
          {(['grid', 'text', 'form'] as ViewMode[]).map((v) => (
            <button
              key={v}
              className={p.view === v ? 'on' : ''}
              title={v === 'text' ? 'Show result in text (Ctrl+L)' : undefined}
              onClick={() => p.onView(v)}
            >
              {{ grid: 'Grid', text: 'Text', form: 'Form' }[v]}
            </button>
          ))}
        </span>
        {editable ? (
          <>
            <button title="Add new row (Insert)" onClick={() => addRow()}>
              + Row
            </button>
            <button
              title="Duplicate current row"
              disabled={!cur}
              onClick={() => cur && addRow(cur.row)}
            >
              ⧉ Dup
            </button>
            <button
              title="Delete selected rows (Del)"
              disabled={!selRows.size}
              onClick={deleteRows}
            >
              ✕ Delete
            </button>
            <button
              className={dirty ? 'primary' : ''}
              disabled={!dirty || saving}
              onClick={save}
              title="Ctrl+S"
            >
              {saving ? 'Saving…' : `Save${dirty ? ` (${pending})` : ''}`}
            </button>
            <button disabled={!dirty} onClick={cancel}>
              Cancel
            </button>
            {!keyIdx.length && (
              <span className="warn" title="Updates and deletes match every column and use LIMIT 1">
                no primary key
              </span>
            )}
          </>
        ) : (
          <span className="badge" title={why}>
            Read Only
          </span>
        )}
        {p.onExport && (
          <button title="Export all rows (Ctrl+Shift+E)" onClick={p.onExport}>
            Export…
          </button>
        )}
        <input
          className="grid-filter"
          placeholder="Filter rows…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="muted">
          {order.length === draft.rows.length
            ? draft.rows.length
            : `${order.length} of ${draft.rows.length}`}{' '}
          row(s)
        </span>
      </div>
      {status && <pre className={'msg ' + (status.ok ? 'ok' : 'err')}>{status.text}</pre>}

      <div className="data-grid-body" style={{ display: p.view === 'grid' ? 'flex' : 'none' }}>
        <Grid
          serverSort={p.serverSort}
          onServerSort={p.onServerSort}
          columns={columns}
          rows={draft.rows}
          filter={filter}
          editable={editable}
          readOnlyCol={(c) => isBinary(c) || isGenerated(c)}
          rowClass={rowClass}
          cellChanged={(r, c) => draft.changed.has(`${r}:${c}`)}
          selRows={selRows}
          onSelRows={setSelRows}
          cur={cur}
          onCur={setCur}
          onEdit={(r, c, text) => setCell(r, c, text)}
          onDeleteRows={deleteRows}
          onOpenValue={(r, c) => setValueAt({ row: r, col: c })}
          onContextMenu={openMenu}
          onOrder={setOrder}
        />
      </div>
      {p.view === 'text' && (
        <pre className="text-view">
          {toTextTable(
            columns,
            order.map((r) => draft.rows[r])
          )}
        </pre>
      )}
      {p.view === 'form' && (
        <div className="form-view">
          <div className="pager">
            <button disabled={formPos <= 0} onClick={() => setCur({ row: order[0], col: 0 })}>
              |◀
            </button>
            <button
              disabled={formPos <= 0}
              onClick={() => setCur({ row: order[formPos - 1], col: 0 })}
            >
              ◀
            </button>
            <span>
              Row {formPos + 1} of {order.length}
            </span>
            <button
              disabled={formPos >= order.length - 1}
              onClick={() => setCur({ row: order[formPos + 1], col: 0 })}
            >
              ▶
            </button>
            <button
              disabled={formPos >= order.length - 1}
              onClick={() => setCur({ row: order[order.length - 1], col: 0 })}
            >
              ▶|
            </button>
          </div>
          {formRow !== undefined && (
            <div className="form-fields">
              {columns.map((name, c) => {
                const v = draft.rows[formRow][c]
                const ro = !editable || draft.locked.has(formRow) || isBinary(c) || isGenerated(c)
                return (
                  <label key={c} className={draft.changed.has(`${formRow}:${c}`) ? 'changed' : ''}>
                    <span title={type(c)}>{name}</span>
                    <input
                      value={v === null || typeof v === 'object' ? '' : String(v)}
                      placeholder={v === null || typeof v === 'object' ? display(v) : ''}
                      readOnly={ro}
                      onChange={(e) => setCell(formRow, c, e.target.value)}
                    />
                    <button
                      onClick={() => setValueAt({ row: formRow, col: c })}
                      title="Open in editor"
                    >
                      …
                    </button>
                  </label>
                )
              })}
            </div>
          )}
        </div>
      )}

      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {valueAt && (
        <ValueEditor
          column={columns[valueAt.col]}
          type={type(valueAt.col)}
          binary={isBinary(valueAt.col)}
          value={draft.rows[valueAt.row][valueAt.col]}
          readOnly={!editable || draft.locked.has(valueAt.row) || isGenerated(valueAt.col)}
          fetchFull={fetchFull}
          onApply={(v) => setCell(valueAt.row, valueAt.col, v)}
          onClose={() => setValueAt(null)}
        />
      )}
    </div>
  )
}
