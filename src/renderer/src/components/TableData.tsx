import { useEffect, useMemo, useRef, useState } from 'react'
import type { ResultSet } from '../../../shared/types'
import { DataGrid, confirmDiscard, type ViewMode } from './DataGrid'
import { CustomFilterDialog } from './MoreDialogs'

interface Props {
  sessionId: string
  db: string
  table: string
  visible: boolean
  readOnly?: boolean
  refreshKey: number
  view: ViewMode
  onView: (v: ViewMode) => void
  /** export every row matching the current WHERE filter */
  onExport: (where: string) => void
  /** export one column of every row matching the current WHERE filter */
  onExportColumn?: (where: string, column: string) => void
  /** Custom Filter dialog (Ctrl+Shift+B) */
  filterOpen: boolean
  onFilterOpen: (open: boolean) => void
}

/** SQLyog's "Table Data" tab: the selected table, paged with First row / # of rows. Key it by db+table. */
export function TableData(p: Props): React.JSX.Element {
  const { sessionId, db, table, visible, refreshKey } = p
  const [offset, setOffset] = useState(0)
  const [limit, setLimit] = useState(1000)
  const [where, setWhere] = useState('')
  const [orderBy, setOrderBy] = useState<{ col: string; dir: 'ASC' | 'DESC' } | null>(null)
  const [whereDraft, setWhereDraft] = useState('')
  const [data, setData] = useState<(ResultSet & { v: number }) | null>(null)
  const loadedKey = useRef('')
  const [error, setError] = useState('')
  const [run, setRun] = useState(0)

  const key = [db, table, offset, limit, where, orderBy?.col, orderBy?.dir, refreshKey, run].join(
    '\u0000'
  )
  useEffect(() => {
    if (!visible || !table || key === loadedKey.current) return
    loadedKey.current = key
    window.api
      .tableData(sessionId, db, table, offset, limit, where, orderBy ?? undefined)
      .then((r) => {
        setData({ ...(r.results[0] as ResultSet), v: Date.now() })
        setError('')
      })
      .catch((e) => setError(e.message))
  }, [visible, key, sessionId, db, table, offset, limit, where, orderBy])

  const source = useMemo(() => (p.readOnly ? null : { db, table }), [db, table, p.readOnly])

  if (!table)
    return <div className="empty">Select a table in the Object Browser to view its data.</div>

  // every navigation goes through here so unsaved grid edits are not silently dropped
  const go = async (fn: () => void): Promise<void> => {
    if (await confirmDiscard(sessionId)) fn()
  }
  const last = async (): Promise<void> => {
    try {
      const n = await window.api.tableCount(sessionId, db, table, where)
      go(() => setOffset(Math.max(0, Math.floor((n - 1) / limit) * limit)))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const pager = (
    <span className="pager-inline">
      <b>
        {db}.{table}
      </b>
      <button title="First" onClick={() => go(() => setOffset(0))}>
        |◀
      </button>
      <button title="Previous" onClick={() => go(() => setOffset((o) => Math.max(0, o - limit)))}>
        ◀
      </button>
      <button
        title="Next"
        disabled={!!data && data.rows.length < limit}
        onClick={() => go(() => setOffset((o) => o + limit))}
      >
        ▶
      </button>
      <button title="Last" onClick={last}>
        ▶|
      </button>
      <label>
        First row:
        <input
          type="number"
          min={0}
          value={offset}
          onChange={(e) => go(() => setOffset(Math.max(0, Number(e.target.value))))}
        />
      </label>
      <label>
        # of rows:
        <input
          type="number"
          min={1}
          value={limit}
          onChange={(e) => go(() => setLimit(Math.max(1, Number(e.target.value))))}
        />
      </label>
      <button title="Refresh" onClick={() => go(() => setRun((r) => r + 1))}>
        ⟳
      </button>
      <button title="Custom Filter (Ctrl+Shift+B)" onClick={() => p.onFilterOpen(true)}>
        ⏷ Filter…
      </button>
      <form
        className="where"
        onSubmit={(e) => {
          e.preventDefault()
          go(() => {
            setOffset(0)
            setWhere(whereDraft)
          })
        }}
      >
        WHERE
        <input
          value={whereDraft}
          placeholder="e.g. id > 10 (Enter to apply)"
          onChange={(e) => setWhereDraft(e.target.value)}
        />
      </form>
    </span>
  )

  return (
    <div className="table-data">
      {p.filterOpen && data && (
        <CustomFilterDialog
          db={db}
          table={table}
          columns={data.columns.map((c) => c.orgName || c.name)}
          limit={limit}
          onClose={() => p.onFilterOpen(false)}
          onApply={(w) =>
            go(() => {
              setOffset(0)
              setWhere(w)
              setWhereDraft(w)
            })
          }
        />
      )}
      {error && <pre className="msg err">{error}</pre>}
      {data ? (
        <DataGrid
          key={data.v}
          sessionId={sessionId}
          result={data}
          source={source}
          view={p.view}
          onView={p.onView}
          onReload={() => setRun((r) => r + 1)}
          toolbar={pager}
          serverSort={orderBy}
          onServerSort={(col) =>
            // first click ascending, second descending, third back to the table's own order
            go(() =>
              setOrderBy((o) =>
                o?.col !== col ? { col, dir: 'ASC' } : o.dir === 'ASC' ? { col, dir: 'DESC' } : null
              )
            )
          }
          onQuickFilter={(w) =>
            go(() => {
              setOffset(0)
              setWhere(w)
              setWhereDraft(w)
            })
          }
          onExport={() => p.onExport(where)}
          onExportColumn={p.onExportColumn && ((c) => p.onExportColumn!(where, c))}
        />
      ) : (
        <div className="grid-toolbar">{pager}</div>
      )}
    </div>
  )
}
