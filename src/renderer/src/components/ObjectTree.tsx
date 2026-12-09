import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ColumnInfo, DbObjects, IndexInfo } from '../../../shared/types'
import { usePrefs } from '../prefs'
import { ContextMenu, type MenuItem, type MenuState } from './ContextMenu'

export type TreeKind =
  | 'server'
  | 'db'
  | 'folder'
  | 'table'
  | 'view'
  | 'procedure'
  | 'function'
  | 'trigger'
  | 'event'
  | 'column'
  | 'index'

/** What is selected in the Object Browser; F4/F6/F2/Del act on it. */
export interface TreeSel {
  kind: TreeKind
  db: string
  /** object name (column / index name for those kinds) */
  name: string
  /** owning table for columns, indexes and table folders */
  table: string
  /** for folders: which list it holds */
  folder?: keyof DbObjects | 'columns' | 'indexes'
}

export type TreeKey = 'rename' | 'drop' | 'truncate'

interface Props {
  sessionId: string
  label: string
  databases: string[]
  refreshKey: number
  /** the database the connection is using now (shown in bold) */
  currentDb: string
  sel: TreeSel | null
  onSelect: (s: TreeSel) => void
  /** double click / Enter on a table or view, or a routine/trigger/event to alter */
  onActivate: (s: TreeSel) => void
  /** double click on an object name while "Paste object name in editor on double-click" is on */
  onPaste: (s: TreeSel) => void
  onKey: (k: TreeKey, s: TreeSel) => void
  menuFor: (s: TreeSel) => MenuItem[]
}

/** objects whose name can be dragged or double-clicked into the editor */
const PASTABLE: TreeKind[] = [
  'db',
  'table',
  'view',
  'column',
  'procedure',
  'function',
  'trigger',
  'event'
]

/** "Tables (93)" -> the count in a small badge; the text stays the same */
const withCount = (text: string, folder: boolean): React.ReactNode => {
  const m = folder ? /^(.*) (\(\d+\))$/.exec(text) : null
  return m ? (
    <>
      {m[1]} <span className="count">{m[2]}</span>
    </>
  ) : (
    text
  )
}

const FOLDERS: [keyof DbObjects, string, TreeKind][] = [
  ['tables', 'Tables', 'table'],
  ['views', 'Views', 'view'],
  ['procedures', 'Stored Procs', 'procedure'],
  ['functions', 'Functions', 'function'],
  ['triggers', 'Triggers', 'trigger'],
  ['events', 'Events', 'event']
]

const ICON: Record<TreeKind, string> = {
  server: 'server',
  db: 'db',
  folder: 'folder',
  table: 'table',
  view: 'view',
  procedure: 'procedure',
  function: 'function',
  trigger: 'trigger',
  event: 'event',
  column: 'col',
  index: 'index'
}

interface Row {
  key: string
  depth: number
  sel: TreeSel
  text: string
  icon: string
  leaf: boolean
  title?: string
}

const ROW = 24
const LC = new Map<string, string>()
/** lower-case names are looked up on every keystroke: compute each one once */
const lc = (n: string): string => {
  let l = LC.get(n)
  if (l === undefined) {
    if (LC.size > 100000) LC.clear()
    LC.set(n, (l = n.toLowerCase()))
  }
  return l
}
const words = (f: string): string[] => f.toLowerCase().split(/\s+/).filter(Boolean)

interface Suggestion {
  kind: TreeKind
  db: string
  name: string
  folder?: keyof DbObjects
}

const selKey = (s: TreeSel): string =>
  s.kind === 'server' ? 'root' : [s.kind, s.db, s.table, s.folder ?? '', s.name].join('\u0000')

export function ObjectTree(p: Props): React.JSX.Element {
  const prefs = usePrefs()
  const [open, setOpen] = useState<Set<string>>(new Set(['root']))
  const [objects, setObjects] = useState<Record<string, DbObjects>>({})
  const [cols, setCols] = useState<Record<string, ColumnInfo[]>>({})
  const [idx, setIdx] = useState<Record<string, IndexInfo[]>>({})
  /** databases whose routines, triggers and events are still being read (their counts are not final) */
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [menu, setMenu] = useState<MenuState | null>(null)
  const body = useRef<HTMLDivElement>(null)

  // F5: reload whatever is expanded (collapsed nodes reload when they are opened again)
  useEffect(() => {
    for (const key of open) load(key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.refreshKey])

  async function load(key: string): Promise<void> {
    const [kind, db, table, folder] = key.split('\u0000')
    try {
      if (kind === 'db') {
        // tables and views first (one quick query), then the rest fills in behind them
        const t = await window.api.tables(p.sessionId, db)
        const known = objects[db]
        const empty = { procedures: [], functions: [], triggers: [], events: [] }
        setObjects((m) => ({ ...m, [db]: { ...empty, ...m[db], ...t } }))
        if (!('events' in t)) {
          if (!known) setPending((s) => new Set(s).add(db))
          try {
            const o = await window.api.objects(p.sessionId, db)
            setObjects((m) => ({ ...m, [db]: o }))
          } finally {
            setPending((s) => {
              const n = new Set(s)
              n.delete(db)
              return n
            })
          }
        }
      } else if (kind === 'folder' && folder === 'columns') {
        const c = await window.api.columns(p.sessionId, db, table)
        setCols((m) => ({ ...m, [db + '.' + table]: c }))
      } else if (kind === 'folder' && folder === 'indexes') {
        const i = await window.api.indexes(p.sessionId, db, table)
        setIdx((m) => ({ ...m, [db + '.' + table]: i }))
      }
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const toggle = (key: string, force?: boolean): void => {
    const next = new Set(open)
    const isOpen = next.has(key)
    if (force === false || (force === undefined && isOpen)) next.delete(key)
    else if (!isOpen) {
      next.add(key)
      load(key)
    }
    setOpen(next)
  }

  // the tree follows the typed text a moment later, so typing itself never waits for it
  const dfilter = useDeferredValue(filter)
  const filtering = dfilter.trim() !== ''
  // while filtering, the selected database is opened so its matches are visible
  useEffect(() => {
    if (filtering && p.currentDb && !objects[p.currentDb])
      load(selKey({ kind: 'db', db: p.currentDb, name: p.currentDb, table: '' }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtering, p.currentDb])

  // the visible tree, flattened so keyboard navigation can walk it; `auto` = nodes opened by the filter
  const { rows, auto } = useMemo(() => {
    // several words: every one must appear in the name ("user log" finds user_activity_log)
    const terms = words(dfilter)
    const match = (name: string): boolean => {
      const l = lc(name)
      return terms.every((t) => l.includes(t))
    }
    const rows: Row[] = []
    const auto = new Set<string>()
    const push = (
      sel: TreeSel,
      depth: number,
      text: string,
      leaf: boolean,
      title?: string
    ): string => {
      const key = selKey(sel)
      rows.push({ key, depth, sel, text, icon: ICON[sel.kind], leaf, title })
      return key
    }
    push({ kind: 'server', db: '', name: p.label, table: '' }, 0, p.label, false)
    if (open.has('root'))
      for (const db of p.databases) {
        const o = objects[db]
        const anyChild = !!o && FOLDERS.some(([fk]) => o[fk].some(match))
        if (terms.length && !match(db) && !anyChild) continue
        const dk = push({ kind: 'db', db, name: db, table: '' }, 1, db, false)
        const dbOpen = open.has(dk) || (terms.length > 0 && (anyChild || db === p.currentDb))
        if (dbOpen && !open.has(dk)) auto.add(dk)
        if (!dbOpen || !o) continue
        for (const [fk, label, kind] of FOLDERS) {
          const items = o[fk].filter((n) => match(n) || match(db))
          const fkey = push(
            { kind: 'folder', db, name: label, table: '', folder: fk },
            2,
            pending.has(db) && fk !== 'tables' && fk !== 'views'
              ? `${label} …`
              : `${label} (${items.length})`,
            false
          )
          const fOpen = open.has(fkey) || (terms.length > 0 && o[fk].some(match))
          if (fOpen && !open.has(fkey)) auto.add(fkey)
          if (!fOpen) continue
          for (const name of items) {
            const isTable = kind === 'table' || kind === 'view'
            const tk = push({ kind, db, name, table: isTable ? name : '' }, 3, name, !isTable)
            if (!isTable || !open.has(tk)) continue
            const id = db + '.' + name
            const ck = push(
              { kind: 'folder', db, name: 'Columns', table: name, folder: 'columns' },
              4,
              'Columns',
              false
            )
            if (open.has(ck))
              for (const c of cols[id] ?? [])
                push(
                  { kind: 'column', db, name: c.name, table: name },
                  5,
                  `${c.name}, ${c.type}${c.nullable ? '' : ' NOT NULL'}`,
                  true,
                  [
                    c.key === 'PRI' ? 'Primary key' : '',
                    c.default !== null ? 'Default: ' + c.default : '',
                    c.extra
                  ]
                    .filter(Boolean)
                    .join('  ')
                )
            if (kind === 'view') continue
            const ik = push(
              { kind: 'folder', db, name: 'Indexes', table: name, folder: 'indexes' },
              4,
              'Indexes',
              false
            )
            if (open.has(ik))
              for (const i of idx[id] ?? [])
                push(
                  { kind: 'index', db, name: i.name, table: name },
                  5,
                  `${i.name}${i.unique ? ' (unique)' : ''}`,
                  true,
                  i.columns.join(', ')
                )
          }
        }
      }
    return { rows, auto }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dfilter, open, objects, pending, cols, idx, p.databases, p.label, p.currentDb])
  const effOpen = (k: string): boolean => open.has(k) || auto.has(k)

  // primary key columns and the PRIMARY index get a key icon
  const pkCols = useMemo(
    () =>
      new Set(
        Object.entries(cols).flatMap(([t, cs]) =>
          cs.filter((c) => c.key === 'PRI').map((c) => t + '.' + c.name)
        )
      ),
    [cols]
  )
  const iconOf = (r: Row): string =>
    (r.sel.kind === 'column' && pkCols.has(`${r.sel.db}.${r.sel.table}.${r.sel.name}`)) ||
    (r.sel.kind === 'index' && r.sel.name === 'PRIMARY')
      ? 'pk'
      : r.icon

  const current = p.sel ? selKey(p.sel) : ''
  const pos = rows.findIndex((r) => r.key === current)

  const select = (r: Row): void => {
    p.onSelect(r.sel)
    // like SQLyog, selecting a database opens it
    if (r.sel.kind === 'db' && !open.has(r.key)) toggle(r.key, true)
  }

  const [scrollTop, setScrollTop] = useState(0)
  const scrollToRow = (i: number, center = false): void => {
    const b = body.current
    if (!b) return
    const top = i * ROW
    if (center) b.scrollTop = Math.max(0, top - b.clientHeight / 2)
    else if (top < b.scrollTop) b.scrollTop = top
    else if (top + ROW > b.scrollTop + b.clientHeight) b.scrollTop = top + ROW - b.clientHeight
  }

  // ---- type-ahead under the search box ----
  const [sugOpen, setSugOpen] = useState(false)
  const [sugIdx, setSugIdx] = useState(0)
  const pendingScroll = useRef('')
  const suggestions = useMemo((): Suggestion[] => {
    const terms = words(dfilter)
    if (!terms.length || !prefs.searchSuggestions) return []
    const hit = (n: string): number => {
      const l = lc(n)
      return terms.every((t) => l.includes(t)) ? (l.startsWith(terms[0]) ? 0 : 1) : -1
    }
    const found: (Suggestion & { rank: number })[] = []
    for (const db of p.databases) {
      const h = hit(db)
      if (h >= 0) found.push({ kind: 'db', db, name: db, rank: h + 4 })
    }
    for (const [db, o] of Object.entries(objects))
      for (const [fk, , kind] of FOLDERS)
        for (const name of o[fk]) {
          const h = hit(name)
          if (h >= 0)
            found.push({ kind, db, name, folder: fk, rank: h + (db === p.currentDb ? 0 : 2) })
        }
    found.sort((x, y) => x.rank - y.rank || x.name.length - y.name.length)
    return found.slice(0, 10)
  }, [dfilter, objects, p.databases, p.currentDb, prefs.searchSuggestions])

  const jump = (g: Suggestion): void => {
    const dbKey = selKey({ kind: 'db', db: g.db, name: g.db, table: '' })
    const next = new Set(open).add('root').add(dbKey)
    const isTable = g.kind === 'table' || g.kind === 'view'
    if (g.folder) {
      const label = FOLDERS.find(([fk]) => fk === g.folder)![1]
      next.add(selKey({ kind: 'folder', db: g.db, name: label, table: '', folder: g.folder }))
    }
    setOpen(next)
    if (!objects[g.db]) load(dbKey)
    const sel: TreeSel = { kind: g.kind, db: g.db, name: g.name, table: isTable ? g.name : '' }
    p.onSelect(sel)
    pendingScroll.current = selKey(sel)
    setSugOpen(false)
  }
  useEffect(() => {
    const k = pendingScroll.current
    const i = k ? rows.findIndex((r) => r.key === k) : -1
    if (i < 0) return
    pendingScroll.current = ''
    scrollToRow(i, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows])

  const onKey = (e: React.KeyboardEvent): void => {
    const r = rows[pos]
    const handled = (): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    const go = (i: number): void => {
      if (i < 0 || i >= rows.length) return
      select(rows[i])
      scrollToRow(i)
    }
    if (!r) {
      if (e.key.startsWith('Arrow') && rows.length) {
        handled()
        go(0)
      }
      return
    }
    const parent = (): number => {
      for (let i = pos - 1; i >= 0; i--) if (rows[i].depth < r.depth) return i
      return pos
    }
    const keys: Record<string, () => void> = {
      ArrowDown: () => go(pos + 1),
      ArrowUp: () => go(pos - 1),
      Home: () => go(0),
      End: () => go(rows.length - 1),
      ArrowRight: () => (!r.leaf && !effOpen(r.key) ? toggle(r.key, true) : go(pos + 1)),
      ArrowLeft: () => (!r.leaf && effOpen(r.key) ? toggle(r.key, false) : go(parent())),
      Enter: () => p.onActivate(r.sel),
      F2: () => p.onKey('rename', r.sel),
      Delete: () => p.onKey(e.shiftKey ? 'truncate' : 'drop', r.sel)
    }
    const fn = keys[e.key]
    if (!fn) return
    handled()
    fn()
  }

  return (
    <div className="tree">
      <input
        className="tree-filter"
        placeholder="Filter databases / tables"
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value)
          setSugOpen(true)
          setSugIdx(0)
        }}
        onFocus={() => setSugOpen(true)}
        onBlur={() => setSugOpen(false)}
        onKeyDown={(e) => {
          if (!suggestions.length || !sugOpen) return
          if (e.key === 'ArrowDown') setSugIdx((i) => Math.min(i + 1, suggestions.length - 1))
          else if (e.key === 'ArrowUp') setSugIdx((i) => Math.max(i - 1, 0))
          else if (e.key === 'Enter') jump(suggestions[Math.min(sugIdx, suggestions.length - 1)])
          else if (e.key === 'Escape') setSugOpen(false)
          else return
          e.preventDefault()
        }}
      />
      {sugOpen && suggestions.length > 0 && (
        <div className="tree-suggest">
          {suggestions.map((g, i) => (
            <div
              key={g.kind + '\u0000' + g.db + '\u0000' + g.name}
              className={i === sugIdx ? 'on' : ''}
              // mouse down, not click: the input would lose focus (and close the list) first
              onMouseDown={(e) => {
                e.preventDefault()
                jump(g)
              }}
            >
              <span className={'ico ico-' + ICON[g.kind]} />
              {g.name}
              <span className="muted">{g.kind === 'db' ? 'database' : `${g.db} · ${g.kind}`}</span>
            </div>
          ))}
        </div>
      )}
      <div
        className="tree-body"
        ref={body}
        tabIndex={0}
        onKeyDown={onKey}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        {/* only the rows in view are drawn: a schema with thousands of tables stays quick */}
        <div style={{ height: Math.max(0, Math.floor(scrollTop / ROW) - 8) * ROW }} />
        {rows
          .slice(
            Math.max(0, Math.floor(scrollTop / ROW) - 8),
            Math.ceil((scrollTop + (body.current?.clientHeight || 800)) / ROW) + 8
          )
          .map((r) => (
            <div
              key={r.key}
              className={
                'tree-node' +
                (r.key === current ? ' selected' : '') +
                (r.sel.kind === 'db' && r.sel.db === p.currentDb ? ' current-db' : '')
              }
              style={{ paddingLeft: r.depth * 14 + 4 }}
              title={r.title}
              onMouseDown={() => select(r)}
              // drag a name into the editor (Monaco inserts dropped text)
              draggable={PASTABLE.includes(r.sel.kind)}
              onDragStart={(e) => e.dataTransfer.setData('text/plain', '`' + r.sel.name + '`')}
              onDoubleClick={() => {
                if (prefs.pasteOnDoubleClick && PASTABLE.includes(r.sel.kind)) p.onPaste(r.sel)
                else if (
                  ['table', 'view', 'procedure', 'function', 'trigger', 'event'].includes(
                    r.sel.kind
                  )
                )
                  p.onActivate(r.sel)
                else if (!r.leaf && r.sel.kind !== 'db') toggle(r.key)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                select(r)
                const items = p.menuFor(r.sel)
                if (items.length) setMenu({ x: e.clientX, y: e.clientY, items })
              }}
            >
              <span
                className="tree-toggle"
                onMouseDown={(e) => {
                  e.stopPropagation()
                  p.onSelect(r.sel)
                  if (!r.leaf) toggle(r.key)
                }}
              >
                {r.leaf ? '' : effOpen(r.key) ? '▾' : '▸'}
              </span>
              <span className={'ico ico-' + iconOf(r)} />
              {withCount(r.text, r.sel.kind === 'folder')}
            </div>
          ))}
        <div
          style={{
            height:
              Math.max(
                0,
                rows.length - Math.ceil((scrollTop + (body.current?.clientHeight || 800)) / ROW) - 8
              ) * ROW
          }}
        />
      </div>
      {error && <div className="tree-error">{error}</div>}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}
