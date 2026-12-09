import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { EditValue } from '../../../shared/types'
import { display } from '../gridFormat'

const ROW_H = 26
const NUM_W = 48

const isSpecial = (v: EditValue): boolean => v === null || typeof v === 'object'

function initialWidth(name: string, rows: EditValue[][], i: number): number {
  let len = name.length
  for (const r of rows.slice(0, 200)) len = Math.max(len, display(r[i]).length)
  return Math.min(400, Math.max(60, len * 7 + 18))
}

/** a cell's sort key, computed once per cell (not once per comparison): NULL, or its text plus its number (NaN when it is not one) */
interface SortKey {
  s: string
  n: number
}
const sortKey = (v: EditValue): SortKey | null => {
  if (v === null) return null
  const s = display(v)
  return { s, n: s === '' ? NaN : Number(s) }
}
const collator = new Intl.Collator()

function compareKeys(a: SortKey | null, b: SortKey | null): number {
  if (a === b) return 0
  if (a === null) return -1
  if (b === null) return 1
  if (!isNaN(a.n) && !isNaN(b.n)) return a.n - b.n
  return collator.compare(a.s, b.s)
}

export interface Cursor {
  row: number
  col: number
}

interface Props {
  columns: string[]
  rows: EditValue[][]
  /** text filter: only rows with a cell containing it are shown */
  filter?: string
  editable?: boolean
  readOnlyCol?: (col: number) => boolean
  rowClass?: (row: number) => string
  cellChanged?: (row: number, col: number) => boolean
  /** row indexes (into `rows`) that are selected */
  selRows: Set<number>
  onSelRows: (s: Set<number>) => void
  cur: Cursor | null
  onCur: (c: Cursor | null) => void
  onEdit?: (row: number, col: number, text: string) => void
  onDeleteRows?: () => void
  onOpenValue?: (row: number, col: number) => void
  onContextMenu?: (e: React.MouseEvent, row: number | null, col: number | null) => void
  /** Table Data: the whole table is sorted by the server (ORDER BY), not just the loaded page */
  serverSort?: { col: string; dir: 'ASC' | 'DESC' } | null
  onServerSort?: (col: string) => void
  /** visible order, reported so copy/export and the form view follow the sort and filter */
  onOrder?: (order: number[]) => void
}

/**
 * Virtualised result grid (only visible rows are in the DOM). Sorting and filtering change the view only;
 * every callback uses indexes into `rows`. Give it a new `key` per result set.
 */
export function Grid(p: Props): React.JSX.Element {
  const [widths, setWidths] = useState(() => p.columns.map((c, i) => initialWidth(c, p.rows, i)))
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [editing, setEditing] = useState<{
    row: number
    col: number
    text: string
    initial: string
  } | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(300)
  const [anchor, setAnchor] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { rows, filter } = p
  const order = useMemo(() => {
    let idx = rows.map((_, i) => i)
    const f = filter?.trim().toLowerCase()
    if (f) idx = idx.filter((i) => rows[i].some((v) => display(v).toLowerCase().includes(f)))
    if (sort) {
      const keys = rows.map((r) => sortKey(r[sort.col]))
      idx.sort((a, b) => compareKeys(keys[a], keys[b]) * sort.dir)
    }
    return idx
  }, [rows, filter, sort])

  const { onOrder } = p
  useLayoutEffect(() => onOrder?.(order), [order, onOrder])

  const pos = p.cur ? order.indexOf(p.cur.row) : -1
  const template = `${NUM_W}px ${widths.map((w) => w + 'px').join(' ')}`
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 2)
  const last = Math.min(order.length, first + Math.ceil(height / ROW_H) + 4)

  const canEdit = (col: number): boolean => !!p.editable && col >= 0 && !p.readOnlyCol?.(col)

  const startResize = (i: number, e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const x0 = e.clientX
    const w0 = widths[i]
    const move = (ev: MouseEvent): void =>
      setWidths((ws) => ws.map((w, j) => (j === i ? Math.max(30, w0 + ev.clientX - x0) : w)))
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const focusGrid = (): void => box.current?.focus({ preventScroll: true })

  const moveTo = (viewPos: number, col: number): void => {
    if (!order.length) return
    const vp = Math.min(order.length - 1, Math.max(0, viewPos))
    const c = Math.min(p.columns.length - 1, Math.max(-1, col))
    p.onCur({ row: order[vp], col: c })
    p.onSelRows(new Set([order[vp]]))
    setAnchor(vp)
    const el = box.current!
    if (vp * ROW_H < el.scrollTop) el.scrollTop = vp * ROW_H
    else if ((vp + 2) * ROW_H > el.scrollTop + el.clientHeight)
      el.scrollTop = (vp + 2) * ROW_H - el.clientHeight
  }

  const beginEdit = (row: number, col: number, text?: string): void => {
    if (!canEdit(col)) {
      if (col >= 0) p.onOpenValue?.(row, col)
      return
    }
    const v = p.rows[row][col]
    const initial = isSpecial(v) ? '' : String(v)
    setEditing({ row, col, text: text ?? initial, initial })
  }

  const commit = (move?: [number, number]): void => {
    if (!editing) return
    // opening a cell and leaving it unchanged must not turn NULL / DEFAULT into an empty string
    if (editing.text !== editing.initial) p.onEdit?.(editing.row, editing.col, editing.text)
    const vp = order.indexOf(editing.row)
    setEditing(null)
    focusGrid()
    if (move) moveTo(vp + move[0], editing.col + move[1])
  }

  const selectRow = (vp: number, e: React.MouseEvent): void => {
    const row = order[vp]
    if (e.shiftKey && anchor !== null) {
      const [a, b] = [Math.min(anchor, vp), Math.max(anchor, vp)]
      p.onSelRows(new Set(order.slice(a, b + 1)))
    } else if (e.ctrlKey || e.metaKey) {
      const s = new Set(p.selRows)
      if (s.has(row)) s.delete(row)
      else s.add(row)
      p.onSelRows(s)
      setAnchor(vp)
    } else {
      p.onSelRows(new Set([row]))
      setAnchor(vp)
    }
    p.onCur({ row, col: -1 })
  }

  const copy = (): void => {
    const sel = order.filter((r) => p.selRows.has(r))
    const asText = (v: EditValue): string => (v === null ? '' : display(v))
    const text =
      p.cur && p.cur.col >= 0 && sel.length <= 1
        ? asText(p.rows[p.cur.row][p.cur.col])
        : sel.map((r) => p.rows[r].map(asText).join('\t')).join('\n')
    navigator.clipboard.writeText(text)
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (editing) return
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 'c') {
      copy()
      e.preventDefault()
      return
    }
    if (ctrl && e.key.toLowerCase() === 'a') {
      p.onSelRows(new Set(order))
      e.preventDefault()
      return
    }
    if (e.key === 'Delete' && p.editable && p.selRows.size) {
      p.onDeleteRows?.()
      e.preventDefault()
      return
    }
    if (!p.cur || pos < 0) {
      if (e.key.startsWith('Arrow') && order.length) moveTo(0, 0)
      return
    }
    const page = Math.max(1, Math.floor(height / ROW_H) - 1)
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      PageUp: [-page, 0],
      PageDown: [page, 0],
      Tab: [0, e.shiftKey ? -1 : 1]
    }
    const m = moves[e.key]
    if (m) {
      e.preventDefault()
      moveTo(pos + m[0], p.cur.col + m[1])
    } else if (e.key === 'Home' && ctrl) {
      e.preventDefault()
      moveTo(0, p.cur.col)
    } else if (e.key === 'End' && ctrl) {
      e.preventDefault()
      moveTo(order.length - 1, p.cur.col)
    } else if (e.key === 'F2' || e.key === 'Enter') {
      e.preventDefault()
      beginEdit(p.cur.row, p.cur.col)
    } else if (e.key.length === 1 && !ctrl && !e.altKey && canEdit(p.cur.col)) {
      // typing over a cell starts editing it, like a spreadsheet
      e.preventDefault()
      beginEdit(p.cur.row, p.cur.col, e.key)
    }
  }

  return (
    <div
      className="grid"
      ref={box}
      tabIndex={0}
      onKeyDown={onKey}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onContextMenu={(e) => {
        e.preventDefault()
        p.onContextMenu?.(e, null, null)
      }}
    >
      <div className="grid-head" style={{ gridTemplateColumns: template }}>
        <div className="grid-num" />
        {p.columns.map((c, i) => (
          <div
            key={i}
            className="grid-hcell"
            title="Click to sort, right click for column actions"
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              p.onContextMenu?.(e, null, i)
            }}
            onClick={() =>
              p.onServerSort
                ? p.onServerSort(c)
                : setSort((s) =>
                    s?.col === i ? (s.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 }
                  )
            }
          >
            {c}
            {p.onServerSort
              ? p.serverSort?.col === c && (p.serverSort.dir === 'ASC' ? ' ▲' : ' ▼')
              : sort?.col === i && (sort.dir === 1 ? ' ▲' : ' ▼')}
            <span className="grid-resize" onMouseDown={(e) => startResize(i, e)} />
          </div>
        ))}
      </div>
      <div style={{ height: order.length * ROW_H, position: 'relative' }}>
        {order.slice(first, last).map((ri, k) => {
          const vp = first + k
          return (
            <div
              key={ri}
              className={
                'grid-row' + (p.selRows.has(ri) ? ' sel-row' : '') + ' ' + (p.rowClass?.(ri) ?? '')
              }
              style={{ gridTemplateColumns: template, top: vp * ROW_H }}
            >
              <div
                className="grid-num"
                onMouseDown={(e) => {
                  if (e.button === 2 && p.selRows.has(ri)) return
                  selectRow(vp, e)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  p.onContextMenu?.(e, ri, null)
                }}
              >
                {vp + 1}
              </div>
              {p.rows[ri].map((v, ci) => {
                if (editing?.row === ri && editing.col === ci)
                  return (
                    <input
                      key={ci}
                      className="grid-edit"
                      autoFocus
                      value={editing.text}
                      onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                      onBlur={() => commit()}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') commit([1, 0])
                        else if (e.key === 'Tab') {
                          e.preventDefault()
                          commit([0, e.shiftKey ? -1 : 1])
                        } else if (e.key === 'Escape') {
                          setEditing(null)
                          focusGrid()
                        }
                      }}
                    />
                  )
                const isCur = p.cur?.row === ri && p.cur.col === ci
                return (
                  <div
                    key={ci}
                    className={
                      'grid-cell' +
                      (isSpecial(v) ? ' null' : '') +
                      (p.cellChanged?.(ri, ci) ? ' changed' : '') +
                      (isCur ? ' sel' : '')
                    }
                    onMouseDown={(e) => {
                      // right-click inside a multi-row selection keeps the selection
                      if (e.button === 2 && p.selRows.has(ri) && p.selRows.size > 1) return
                      if (e.shiftKey || e.ctrlKey) selectRow(vp, e)
                      else {
                        p.onSelRows(new Set([ri]))
                        setAnchor(vp)
                      }
                      p.onCur({ row: ri, col: ci })
                    }}
                    onDoubleClick={() => beginEdit(ri, ci)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      p.onContextMenu?.(e, ri, ci)
                    }}
                    title={
                      v !== null && display(v).length > 60 ? display(v).slice(0, 2000) : undefined
                    }
                  >
                    {display(v)}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}
