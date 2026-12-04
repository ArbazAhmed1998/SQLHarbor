import { useEffect, useRef, useState } from 'react'
import type { ConnConfig, SessionInfo } from '../../shared/types'
import { AskHost, ask, askConfirm, askPassword, tell } from './components/Ask'
import { Icon } from './components/Icon'
import { ConnectionDialog } from './components/ConnectionDialog'
import { Welcome } from './components/Welcome'
import { confirmDiscard } from './components/DataGrid'
import { ContextMenu, type MenuItem, type MenuState } from './components/ContextMenu'
import { OrganizeFavoritesDialog, PreferencesDialog, type Favorite } from './components/MoreDialogs'
import {
  Workspace,
  type Action,
  type SessionWorkspace,
  type WorkspaceHandle
} from './components/Workspace'
import { getPrefs, isDarkTheme, setPrefs, usePrefs } from './prefs'

interface Conn {
  cfg: ConnConfig
  info: SessionInfo
  restore?: SessionWorkspace
  /** position in the saved session (restore opens connections in parallel and sorts by this) */
  order?: number
}

/** What is saved between runs (Restore session) and in session files (Ctrl+Shift+S). */
interface SessionFile {
  /** saved connection id + its query tabs; passwords stay in the encrypted connection store */
  conns: { connId: string; workspace: SessionWorkspace }[]
  active: number
}

/** Key combo as written in SQLyog's menus, e.g. "Ctrl+Alt+Shift+S". Letters/digits come from the
 * physical key so Ctrl+Alt (AltGr) and Shift+digit combos work on any keyboard layout. */
function comboOf(e: KeyboardEvent): string {
  const ctrl = e.ctrlKey || e.metaKey
  const m = /^(?:Key|Digit)(\w)$/.exec(e.code)
  const k = m ? m[1] : e.key.length === 1 ? e.key.toUpperCase() : e.key
  const combo = `${ctrl ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${k}`
  // Preferences: "Switch F5 and F9 functionalities"
  return getPrefs().swapF5F9 ? combo.replace(/F(5|9)$/, (_, n) => (n === '5' ? 'F9' : 'F5')) : combo
}

interface AppCommands {
  connect: () => void
  disconnect: () => void
  cycle: (d: number) => void
  addFavorite: () => void
  saveSession: () => void
  openSession: () => void
  endSession: () => void
}

/** SQLyog's keyboard map (default F9 = execute, F5 = refresh). Returns false if the key is not ours.
 * F2 / Del / Shift+Del only act in the Object Browser and are handled there. */
function shortcut(e: KeyboardEvent, w: WorkspaceHandle | undefined, app: AppCommands): boolean {
  const act = (a: Action) => () => w?.action(a)
  const map: Record<string, () => void> = {
    'Ctrl+M': app.connect,
    'Ctrl+W': app.disconnect,
    'Ctrl+F4': app.disconnect,
    'Ctrl+PageUp': () => (w?.cycleTab(-1) ? undefined : app.cycle(-1)),
    'Ctrl+PageDown': () => (w?.cycleTab(1) ? undefined : app.cycle(1)),
    'Ctrl+T': () => w?.newQuery(),
    'Ctrl+O': act('open'),
    'Alt+F2': act('renameTab'),
    'Ctrl+S': act('save'),
    'Ctrl+Shift+S': app.saveSession,
    'Ctrl+Shift+O': app.openSession,
    'Ctrl+Shift+X': app.endSession,
    F5: () => w?.refresh(),
    F9: () => w?.run('current'),
    'Ctrl+F9': () => w?.run('selected'),
    'Shift+F9': () => w?.run('all'),
    F11: () => w?.openTable(),
    'Ctrl+L': () => w?.toggleText(),
    F12: () => w?.format('current'),
    'Ctrl+F12': () => w?.format('selected'),
    'Shift+F12': () => w?.format('all'),
    'Ctrl+Shift+U': () => w?.edit('upper'),
    'Ctrl+Shift+L': () => w?.edit('lower'),
    'Ctrl+Shift+C': () => w?.edit('comment'),
    'Ctrl+Shift+R': () => w?.edit('uncomment'),
    'Ctrl+Shift+1': () => w?.togglePane(1),
    'Ctrl+Shift+2': () => w?.togglePane(2),
    'Ctrl+Shift+3': () => w?.togglePane(3),
    'Ctrl+Shift+T': act('templates'),
    'Ctrl+Shift+F': app.addFavorite,
    // objects (act on the Object Browser selection)
    F4: act('create'),
    F6: act('alter'),
    F7: act('indexes'),
    F10: act('fks'),
    'Ctrl+D': act('createDb'),
    'Ctrl+Alt+R': act('reorder'),
    'Ctrl+Alt+T': act('diagnostics'),
    'Alt+Shift+I': act('tplInsert'),
    'Alt+Shift+U': act('tplUpdate'),
    'Alt+Shift+D': act('tplDelete'),
    'Alt+Shift+S': act('tplSelect'),
    // import / export
    'Ctrl+Alt+C': act('exportTable'),
    'Ctrl+Shift+E': act('exportResult'),
    'Ctrl+Alt+E': act('backup'),
    'Ctrl+Shift+Q': act('script'),
    'Ctrl+Shift+M': act('importCsv'),
    'Ctrl+Alt+Shift+S': act('schemaHtml'),
    // tools
    'Ctrl+U': act('users'),
    'Ctrl+Alt+F': act('flush'),
    // result pane tabs
    'Ctrl+Shift+B': act('filter'),
    'Ctrl+Shift+I': act('info'),
    'Ctrl+Shift+H': act('history')
  }
  const combo = comboOf(e)
  // inside a data grid, Ctrl+S saves the grid's edits instead of the query file
  if (combo === 'Ctrl+S' && (e.target as HTMLElement).closest?.('.data-grid')) return false
  const fn = map[combo]
  if (!fn) return false
  fn()
  return true
}

const MENUS = ['File', 'Edit', 'Favorites', 'Database', 'Table', 'Transactions', 'Tools', 'Help']

const SHORTCUT_HELP = `Execute current / selected / all\tF9 / Ctrl+F9 / Shift+F9
Refresh Object Browser\tF5
New connection / disconnect\tCtrl+M / Ctrl+W
New query tab / open / save\tCtrl+T / Ctrl+O / Ctrl+S
Format current / selected / all\tF12 / Ctrl+F12 / Shift+F12
Create / alter selected object\tF4 / F6
Indexes / foreign keys\tF7 / F10
Rename / drop / truncate (Object Browser)\tF2 / Del / Shift+Del
Table data / text view\tF11 / Ctrl+L
Info / history tab\tCtrl+Shift+I / Ctrl+Shift+H
Export table / result\tCtrl+Alt+C / Ctrl+Shift+E
Backup / execute script / import CSV\tCtrl+Alt+E / Ctrl+Shift+Q / Ctrl+Shift+M
User manager / flush\tCtrl+U / Ctrl+Alt+F
Templates / add favorite\tCtrl+Shift+T / Ctrl+Shift+F
Save / open / end session\tCtrl+Shift+S / Ctrl+Shift+O / Ctrl+Shift+X`

function App(): React.JSX.Element {
  const [conns, setConns] = useState<Conn[]>([])
  const [active, setActive] = useState('')
  const [dialog, setDialog] = useState(false)
  // how the Connect dialog was opened from the Welcome page
  const [dialogFrom, setDialogFrom] = useState<{ id?: string; importNow?: boolean }>({})
  const [starting, setStarting] = useState(true)
  const [favorites, setFavorites] = useState<Favorite[]>([])
  const [modal, setModal] = useState<'prefs' | 'favorites' | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [dragConn, setDragConn] = useState('')
  const handles = useRef(new Map<string, WorkspaceHandle>())
  // tabs of saved connections that could not be reopened at startup (server or tunnel down): they stay in
  // the session, and come back when that connection is opened by hand
  const pending = useRef(new Map<string, SessionWorkspace>())

  const w = (): WorkspaceHandle | undefined => handles.current.get(active)

  const disconnect = async (id = active): Promise<void> => {
    if (!id || !(await confirmDiscard(id))) return
    // closing a connection rolls back whatever its open transaction did
    if (
      handles.current.get(id)?.hasOpenTransaction() &&
      !(await askConfirm(
        'A transaction is still open on this connection. Disconnecting rolls it back.\n\nDisconnect anyway?'
      ))
    )
      return
    // offer to keep the query tabs: they come back when this connection is opened again
    const conn = conns.find((c) => c.info.sessionId === id)
    const kept = handles.current.get(id)?.snapshot()
    if (
      conn &&
      kept?.tabs.some((t) => t.sql?.trim() || t.file) &&
      (await askConfirm(
        `Keep the ${kept.tabs.length} query tab(s) of "${conn.cfg.name}"?\n\nThey will reopen the next time you connect to it.`
      ))
    )
      pending.current.set(conn.cfg.id, kept)
    window.api.closeSession(id)
    handles.current.delete(id)
    const i = conns.findIndex((c) => c.info.sessionId === id)
    const rest = conns.filter((c) => c.info.sessionId !== id)
    setConns(rest)
    if (id === active) setActive(rest[Math.max(0, i - 1)]?.info.sessionId ?? '')
    if (!rest.length) {
      // the user closed their last connection on purpose: that is an empty session, not a lost one
      if (!pending.current.size) window.api.saveSettings('session', { conns: [], active: 0 })
    }
  }

  // ---- sessions ----
  const snapshot = (): SessionFile => ({
    conns: [
      ...conns
        .map((c) => ({
          connId: c.cfg.id,
          workspace: handles.current.get(c.info.sessionId)?.snapshot()
        }))
        .filter((c): c is SessionFile['conns'][number] => !!c.workspace),
      ...[...pending.current].map(([connId, workspace]) => ({ connId, workspace }))
    ],
    active: Math.max(
      0,
      conns.findIndex((c) => c.info.sessionId === active)
    )
  })

  /** Re-opens the connections of a session (by saved connection) with their query tabs. */
  const restoreSession = async (s: SessionFile, onFirst?: () => void): Promise<number> => {
    const saved = await window.api.listConnections()
    const todo: { cfg: ConnConfig; ws: SessionWorkspace; password: string; order: number }[] = []
    for (const c of s.conns) {
      const cfg = saved.find((x) => x.id === c.connId)
      if (!cfg) continue
      // "Save Password" was off: there is nothing stored to reconnect with, so ask
      let password = cfg.password
      if (!password && !cfg.savePassword) {
        const typed = await askPassword(`Password for ${cfg.user}@${cfg.host} (${cfg.name})`)
        if (typed === null) {
          pending.current.set(cfg.id, c.workspace)
          continue
        }
        password = typed
      }
      todo.push({ cfg, ws: c.workspace, password, order: todo.length })
    }
    // all at once: the wait is the slowest connection, not the sum. A host that does not answer fails
    // after 10 s here (15 s when a tunnel has to start) instead of the connection's own 30 s.
    const failed: string[] = []
    const opened: (Conn & { order: number })[] = []
    // while they connect they count as kept tabs, so quitting meanwhile does not drop them from the saved session
    for (const t of todo) pending.current.set(t.cfg.id, t.ws)
    await Promise.all(
      todo.map(async ({ cfg, ws, password, order }) => {
        try {
          const tunnel = cfg.ssh?.enabled || cfg.ssm?.enabled
          const info = await window.api.openSession({
            ...cfg,
            password,
            database: ws.db || cfg.database,
            connectTimeout: Math.min(cfg.connectTimeout, tunnel ? 15 : 10)
          })
          const conn = { cfg, info, restore: ws, order }
          opened.push(conn)
          pending.current.delete(cfg.id)
          // show each connection as soon as it is ready, in the saved order
          setConns((cs) => [...cs, conn].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)))
          if (opened.length === 1) {
            setActive(info.sessionId)
            onFirst?.()
          }
        } catch (e) {
          failed.push(
            `${cfg.name}: ${(e as Error).message}\n(${cfg.host} could not be reached from here. Is the tunnel or VPN on?)`
          )
        }
      })
    )
    // back to the connection that was in front when the session was saved, unless the user already chose one
    const want = opened.find((o) => o.order === s.active) ?? opened[0]
    if (want && opened.length > 1)
      setActive((cur) => (cur === opened[0].info.sessionId ? want.info.sessionId : cur))
    if (failed.length)
      await tell(
        'Could not reconnect:\n' +
          failed.join('\n\n') +
          '\n\nYour query tabs for these connections are kept. Connect to them from the New Connection dialog and they come back.'
      )
    return opened.length
  }

  const started = useRef(false)
  useEffect(() => {
    // StrictMode runs effects twice in development; reconnecting twice would duplicate the session
    if (started.current) return
    started.current = true
    // startup: favorites, and the last session if Preferences say so
    window.api.loadSettings<Favorite[]>('favorites').then((f) => setFavorites(f ?? []))
    ;(async () => {
      if (getPrefs().restoreSession) {
        const s = await window.api.loadSettings<SessionFile>('session').catch(() => null)
        if (s?.conns?.length) await restoreSession(s, () => setStarting(false))
      }
      setStarting(false)
    })()
  }, [])

  const saveFavorites = (f: Favorite[]): void => {
    setFavorites(f)
    window.api.saveSettings('favorites', f)
  }

  /** Change Object Browser Color: update the open connection and the saved one */
  const changeColor = async (sessionId: string, color: string): Promise<void> => {
    const id = conns.find((c) => c.info.sessionId === sessionId)?.cfg.id
    if (!id) return
    setConns((cs) =>
      cs.map((c) => (c.info.sessionId === sessionId ? { ...c, cfg: { ...c.cfg, color } } : c))
    )
    const saved = await window.api.listConnections()
    await window.api.saveConnections(saved.map((x) => (x.id === id ? { ...x, color } : x)))
  }

  const commands: AppCommands = {
    connect: () => setDialog(true),
    disconnect: () => disconnect(),
    cycle: (d) => {
      const i = conns.findIndex((c) => c.info.sessionId === active)
      const next = conns[(i + d + conns.length) % conns.length]
      if (next) setActive(next.info.sessionId)
    },
    addFavorite: async () => {
      const sql = w()?.currentSql().trim()
      if (!sql) return void tell('The query editor is empty. Nothing to add.')
      const name = await ask('Add Favorite: name', sql.split('\n')[0].slice(0, 40))
      if (!name) return
      if (
        favorites.some((f) => f.name === name) &&
        !(await askConfirm(`"${name}" already exists. Replace it?`))
      )
        return
      saveFavorites([...favorites.filter((f) => f.name !== name), { name, sql }])
    },
    saveSession: async () => {
      const file = await window.api.saveAs('session.json', 'json')
      if (file) await window.api.writeText(file, JSON.stringify(snapshot(), null, 2))
    },
    openSession: async () => {
      const file = await window.api.openAny('Open Session Savepoint', 'json')
      if (!file) return
      try {
        const s = JSON.parse(await window.api.readText(file)) as SessionFile
        if (!(await restoreSession(s)))
          await tell('No saved connection of this session could be opened.')
      } catch (e) {
        await tell((e as Error).message)
      }
    },
    endSession: async () => {
      if (!(await askConfirm('End the session? All connections are closed.'))) return
      for (const c of conns) window.api.closeSession(c.info.sessionId)
      handles.current.clear()
      pending.current.clear()
      setConns([])
      setActive('')
      window.api.saveSettings('session', { conns: [], active: 0 })
      setDialog(true)
    }
  }

  // capture phase, so the shortcuts work even while Monaco has focus (and win over its own Ctrl+M etc.)
  const latest = useRef({ commands, dialog, w, snapshot })
  useEffect(() => {
    latest.current = { commands, dialog, w, snapshot }
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const s = latest.current
      if (s.dialog || document.querySelector('.modal-back')) return
      if (shortcut(e, s.w(), s.commands)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    // the session (with unsaved query text) survives closing the window
    const onUnload = (): void => {
      const snap = latest.current.snapshot()
      if (snap.conns.length) window.api.saveSettingsSync('session', snap)
    }
    // drag & drop .sql files: open them in a query tab (big ones can be executed instead)
    const onDragOver = (e: DragEvent): void => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
    }
    const onDrop = async (e: DragEvent): Promise<void> => {
      const files = [...(e.dataTransfer?.files ?? [])]
      if (!files.length) return
      // never let Electron navigate to the dropped file, nor Monaco paste its path
      e.preventDefault()
      e.stopPropagation()
      const ws = latest.current.w()
      if (!ws) return void tell('Connect to a MySQL server first, then drop the file again.')
      for (const f of files) {
        const path = window.api.pathForFile(f)
        if (f.size > 10 * 1024 * 1024) {
          const run = await askConfirm(
            `${f.name} is ${(f.size / 1048576).toFixed(0)} MB, too big to edit comfortably.\n\nExecute it as an SQL script (Ctrl+Shift+Q) instead?`
          )
          if (run) ws.runScriptFile(path)
          continue
        }
        ws.openFile(path, await f.text())
      }
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('beforeunload', onUnload)
    // also every 30 s, so a crash or a Windows restart loses at most half a minute of query text
    const autosave = setInterval(() => {
      const snap = latest.current.snapshot()
      if (snap.conns.length) window.api.saveSettings('session', snap)
    }, 30000)
    window.addEventListener('dragover', onDragOver, true)
    window.addEventListener('drop', onDrop, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('beforeunload', onUnload)
      clearInterval(autosave)
      window.removeEventListener('dragover', onDragOver, true)
      window.removeEventListener('drop', onDrop, true)
    }
  }, [])

  // ---- menu bar ----
  const connected = conns.some((c) => c.info.sessionId === active)
  const it = (
    label: string,
    onClick: () => void,
    shortcut?: string,
    needsConn = true
  ): MenuItem => ({
    label,
    onClick,
    shortcut,
    disabled: needsConn && !connected
  })
  const act = (a: Action) => () => w()?.action(a)
  // built when a menu opens (the items read the active workspace then, not during render)
  const menuItems = (name: string): MenuItem[] => {
    const menus: [string, () => MenuItem[]][] = [
      [
        'File',
        () => [
          it('New Connection…', commands.connect, 'Ctrl+M', false),
          it('New Query Editor', () => w()?.newQuery(), 'Ctrl+T'),
          it('Disconnect', commands.disconnect, 'Ctrl+F4'),
          'separator',
          it('Open…', act('open'), 'Ctrl+O'),
          it('Rename Tab', act('renameTab'), 'Alt+F2'),
          it('Save', act('save'), 'Ctrl+S'),
          it('Save As…', act('saveAs')),
          'separator',
          it('Save Session…', commands.saveSession, 'Ctrl+Shift+S'),
          it('Open Session Savepoint…', commands.openSession, 'Ctrl+Shift+O', false),
          it('End Session', commands.endSession, 'Ctrl+Shift+X', false),
          'separator',
          it('Exit', () => window.close(), 'Alt+F4', false)
        ]
      ],
      [
        'Edit',
        () => [
          it('Undo', () => w()?.editorAction('undo'), 'Ctrl+Z'),
          it('Redo', () => w()?.editorAction('redo'), 'Ctrl+Y'),
          'separator',
          it('Cut', () => w()?.editorAction('editor.action.clipboardCutAction'), 'Ctrl+X'),
          it('Copy', () => w()?.editorAction('editor.action.clipboardCopyAction'), 'Ctrl+C'),
          it('Paste', () => w()?.editorAction('editor.action.clipboardPasteAction'), 'Ctrl+V'),
          it('Select All', () => w()?.editorAction('editor.action.selectAll'), 'Ctrl+A'),
          'separator',
          it('Find…', () => w()?.editorAction('actions.find'), 'Ctrl+F'),
          it('Replace…', () => w()?.editorAction('editor.action.startFindReplace'), 'Ctrl+H'),
          it('Go To…', () => w()?.editorAction('editor.action.gotoLine'), 'Ctrl+G'),
          'separator',
          it('Execute Current Query', () => w()?.run('current'), 'F9'),
          it('Execute Selected Query', () => w()?.run('selected'), 'Ctrl+F9'),
          it('Execute All Queries', () => w()?.run('all'), 'Shift+F9'),
          'separator',
          it('Format Current Query', () => w()?.format('current'), 'F12'),
          it('Format All Queries', () => w()?.format('all'), 'Shift+F12'),
          it('Insert Templates…', act('templates'), 'Ctrl+Shift+T'),
          'separator',
          it('Make Selection Uppercase', () => w()?.edit('upper'), 'Ctrl+Shift+U'),
          it('Make Selection Lowercase', () => w()?.edit('lower'), 'Ctrl+Shift+L'),
          it('Comment Selection', () => w()?.edit('comment'), 'Ctrl+Shift+C'),
          it('Remove Comment From Selection', () => w()?.edit('uncomment'), 'Ctrl+Shift+R'),
          'separator',
          it('Show Result In Text', () => w()?.toggleText(), 'Ctrl+L'),
          it('Hide Object Browser', () => w()?.togglePane(1), 'Ctrl+Shift+1'),
          it('Hide Result Pane', () => w()?.togglePane(2), 'Ctrl+Shift+2'),
          it('Hide SQL Editor', () => w()?.togglePane(3), 'Ctrl+Shift+3')
        ]
      ],
      [
        'Favorites',
        () => [
          it('Add To Favorites…', commands.addFavorite, 'Ctrl+Shift+F'),
          it('Organize Favorites…', () => setModal('favorites'), undefined, false),
          ...(favorites.length ? (['separator'] as MenuItem[]) : []),
          ...favorites.map((f) => it(f.name, () => w()?.insertText(f.sql)))
        ]
      ],
      [
        'Database',
        () => [
          it('Create Database…', act('createDb'), 'Ctrl+D'),
          it('Alter Database…', act('alter'), 'F6'),
          'separator',
          it('Backup Database As SQL Dump…', act('backup'), 'Ctrl+Alt+E'),
          it('Execute SQL Script…', act('script'), 'Ctrl+Shift+Q'),
          it('Copy Database To Different Host/Database…', act('copyDb')),
          it('Create Schema For Database In HTML…', act('schemaHtml'), 'Ctrl+Shift+Alt+S')
        ]
      ],
      [
        'Table',
        () => [
          it('Open Table', () => w()?.openTable(), 'F11'),
          it('Custom Filter…', act('filter'), 'Ctrl+Shift+B'),
          it('Create Table…', act('create'), 'F4'),
          it('Alter Table…', act('alter'), 'F6'),
          it('Manage Indexes…', act('indexes'), 'F7'),
          it('Relationships/Foreign Keys…', act('fks'), 'F10'),
          it('Reorder Column(s)…', act('reorder'), 'Ctrl+Alt+R'),
          'separator',
          it('Export Table Data As…', act('exportTable'), 'Ctrl+Alt+C'),
          it('Export All Rows Of Result As…', act('exportResult'), 'Ctrl+Shift+E'),
          it('Import CSV Data…', act('importCsv'), 'Ctrl+Shift+M'),
          it('Copy Table(s) To Different Host/Database…', act('copyTables')),
          it('Table Diagnostics…', act('diagnostics'), 'Ctrl+Alt+T')
        ]
      ],
      [
        'Transactions',
        () => [
          it('Begin Transaction', act('txBegin')),
          it('Commit', act('txCommit')),
          it('Rollback', act('txRollback')),
          'separator',
          it('Savepoint…', act('txSavepoint')),
          it('Rollback To Savepoint…', act('txRollbackTo')),
          'separator',
          it('Toggle Autocommit', act('txAutocommit')),
          {
            label: 'Isolation Level',
            submenu: [
              it('Read Uncommitted', act('txIsolationRU')),
              it('Read Committed', act('txIsolationRC')),
              it('Repeatable Read', act('txIsolationRR')),
              it('Serializable', act('txIsolationSer'))
            ]
          }
        ]
      ],
      [
        'Tools',
        () => [
          it('User Manager…', act('users'), 'Ctrl+U'),
          'separator',
          it('Show Processlist…', act('processlist')),
          it('Show Status…', act('status')),
          it('Show Variables…', act('variables')),
          it('Flush…', act('flush'), 'Ctrl+Alt+F'),
          'separator',
          it('Preferences…', () => setModal('prefs'), undefined, false)
        ]
      ],
      [
        'Help',
        () => [
          it('Keyboard Shortcuts', () => tell(SHORTCUT_HELP), undefined, false),
          'separator',
          it(
            'Open Logs Folder',
            () => {
              void window.api.openLogs()
            },
            undefined,
            false
          ),
          it(
            'About SQLHarbor',
            async () => {
              const i = await window.api.appInfo()
              await tell(
                `SQLHarbor ${i.version}\n\nElectron ${i.electron} · Chromium ${i.chrome} · Node ${i.node}\nLogs: ${i.logs}\n\nFree and open source (MIT). No telemetry.`
              )
            },
            undefined,
            false
          )
        ]
      ]
    ]
    return menus.find(([n]) => n === name)![1]()
  }

  const prefsNow = usePrefs()
  const dark = isDarkTheme(prefsNow)
  const front = conns.find((c) => c.info.sessionId === active)
  return (
    <div className="app">
      <header
        className="topbar"
        // the strip along the top shows which connection is in front: its own colour, red for production
        style={
          {
            '--env': front?.cfg.protect ? '#ef4444' : front?.cfg.color || undefined
          } as React.CSSProperties
        }
      >
        <div className="menubar">
          {MENUS.map((name) => (
            <button
              key={name}
              onMouseDown={(e) => {
                e.preventDefault()
                const r = e.currentTarget.getBoundingClientRect()
                setMenu({ x: r.left, y: r.bottom, items: menuItems(name) })
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="conn-tabs">
          {conns.map((c) => (
            <div
              key={c.info.sessionId}
              className={
                'conn-tab' +
                (c.info.sessionId === active ? ' active' : '') +
                (dragConn === c.info.sessionId ? ' dragging' : '')
              }
              // drag a connection onto another to put it there
              draggable
              onDragStart={(e) => {
                setDragConn(c.info.sessionId)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (!dragConn || dragConn === c.info.sessionId) return
                e.preventDefault()
                setConns((cs) => {
                  const from = cs.findIndex((x) => x.info.sessionId === dragConn)
                  const to = cs.findIndex((x) => x.info.sessionId === c.info.sessionId)
                  const next = [...cs]
                  next.splice(to, 0, next.splice(from, 1)[0])
                  return next
                })
              }}
              onDragEnd={() => setDragConn('')}
              style={{ '--conn-color': c.cfg.color } as React.CSSProperties}
              onClick={() => setActive(c.info.sessionId)}
              title={`${c.cfg.user}@${c.cfg.host}:${c.cfg.port}`}
            >
              {c.info.sslCipher && (
                <span title={'SSL: ' + c.info.sslCipher}>
                  <Icon name="lock" size={12} />
                </span>
              )}
              {c.cfg.name}
              <span
                className="close"
                title="Disconnect (Ctrl+W)"
                onClick={(e) => {
                  e.stopPropagation()
                  disconnect(c.info.sessionId)
                }}
              >
                ×
              </span>
            </div>
          ))}
          <button
            className="conn-new"
            title="New Connection (Ctrl+M)"
            onClick={() => setDialog(true)}
          >
            <Icon name="plus" /> New Connection
          </button>
        </div>
        <button
          className="theme-toggle"
          title={dark ? 'Switch to the light theme' : 'Switch to the dark theme'}
          onClick={() => setPrefs({ ...prefsNow, theme: dark ? 'light' : 'dark' })}
        >
          <Icon name={dark ? 'sun' : 'moon'} /> {dark ? 'Light' : 'Dark'}
        </button>
      </header>

      {conns.map((c) => (
        <Workspace
          key={c.info.sessionId}
          ref={(h) => {
            if (h) handles.current.set(c.info.sessionId, h)
          }}
          cfg={c.cfg}
          info={c.info}
          active={c.info.sessionId === active}
          restore={c.restore}
          onColor={(color) => changeColor(c.info.sessionId, color)}
          targets={conns
            .filter((x) => x.info.sessionId !== c.info.sessionId)
            .map((x) => ({
              sessionId: x.info.sessionId,
              label: `${x.cfg.name} (${x.cfg.user}@${x.cfg.host})`
            }))}
        />
      ))}
      {!conns.length && (
        <Welcome
          starting={starting}
          refresh={dialog}
          onNew={() => setDialog(true)}
          onOpenSaved={(id) => {
            setDialogFrom({ id })
            setDialog(true)
          }}
          onImportSqlyog={() => {
            setDialogFrom({ importNow: true })
            setDialog(true)
          }}
        />
      )}

      {dialog && (
        <ConnectionDialog
          initialId={dialogFrom.id}
          importOnOpen={dialogFrom.importNow}
          onCancel={() => {
            setDialog(false)
            setDialogFrom({})
          }}
          onConnect={(cfg, info) => {
            const restore = pending.current.get(cfg.id)
            pending.current.delete(cfg.id)
            setConns((cs) => [...cs, { cfg, info, restore }])
            setActive(info.sessionId)
            setDialog(false)
            setDialogFrom({})
          }}
        />
      )}
      {modal === 'prefs' && <PreferencesDialog onClose={() => setModal(null)} />}
      {modal === 'favorites' && (
        <OrganizeFavoritesDialog
          favorites={favorites}
          onChange={saveFavorites}
          onClose={() => setModal(null)}
        />
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <AskHost />
    </div>
  )
}

export default App
