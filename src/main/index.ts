import { app, shell, BrowserWindow, ipcMain, dialog, Menu } from 'electron'
import { join } from 'path'
import { readFile, stat, writeFile } from 'fs/promises'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import * as db from './db'
import * as ch from './clickhouse'
import * as tools from './tools'
import * as settings from './settings'
import { listConnections, saveConnections } from './store'
import { createPathGuard, isRunnable, isWebUrl, type PathGuard } from './pathGuard'
import { log, logsDir } from './log'

// files the user picked in a dialog or dropped on the window: the only ones the window may read, write or open
let guard: PathGuard

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    title: 'SQLHarbor',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.maximize()
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    // only web links leave the app; file:, ms-*: and other protocols are dropped
    if (isWebUrl(details.url)) shell.openExternal(details.url)
    return { action: 'deny' }
  })
  // the window never navigates away from the app itself (a dropped file or a stray link)
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow.webContents.getURL()) e.preventDefault()
  })
  mainWindow.webContents.on('render-process-gone', (_, d) => {
    log('error', `window process gone: ${d.reason} (exit ${d.exitCode})`)
    if (d.reason !== 'clean-exit') mainWindow.reload() // the session autosave brings the tabs back
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  const picked = (p: string): string => {
    if (p) guard.grant(p)
    return p
  }
  ipcMain.handle('conn:list', () => listConnections())
  ipcMain.handle('conn:save', (_, conns) => saveConnections(conns))
  ipcMain.handle('conn:test', (_, cfg) => db.testConnection(cfg))
  ipcMain.handle('conn:open', (_, cfg) => db.openSession(cfg))
  ipcMain.handle('conn:reconnect', (_, id) => db.reconnect(id))
  ipcMain.handle('conn:close', (_, id) => db.closeSession(id))
  ipcMain.handle('db:query', (_, id, sql) => db.query(id, sql))
  ipcMain.handle('db:cancel', (_, id) => db.cancel(id))
  ipcMain.handle('db:use', (_, id, name) => db.useDatabase(id, name))
  ipcMain.handle('db:tableData', (_, id, d, t, offset, limit, where, orderBy) =>
    db.tableData(id, d, t, offset, limit, where, orderBy)
  )
  ipcMain.handle('db:tableCount', (_, id, d, t, where) => db.tableCount(id, d, t, where))
  ipcMain.handle('db:applyChanges', (_, id, d, t, changes) => db.applyChanges(id, d, t, changes))
  ipcMain.handle('db:fetchCell', (_, id, d, t, col, key) => db.fetchCell(id, d, t, col, key))
  ipcMain.handle('db:duplicateTable', (_, id, d, t, o) => db.duplicateTable(id, d, t, o))
  ipcMain.handle('tools:tableDef', (_, id, d, t) => tools.tableDef(id, d, t))
  ipcMain.handle('tools:serverLists', (_, id) => tools.serverLists(id))
  ipcMain.handle('tools:objectDdl', (_, id, kind, d, name) => tools.objectDdl(id, kind, d, name))
  // long jobs report progress to the window that started them
  const progress = (e: Electron.IpcMainInvokeEvent) => (text: string) =>
    e.sender.send('progress', text)
  ipcMain.handle('tools:describe', (_, id, sql) => tools.describeQuery(id, sql))
  ipcMain.handle('tools:export', (e, id, sql, o, file) =>
    tools.exportQuery(id, sql, o, guard.check(file), progress(e))
  )
  ipcMain.handle('tools:dump', (e, id, d, o, file) =>
    tools.dumpDatabase(id, d, o, guard.check(file), progress(e))
  )
  ipcMain.handle('tools:runScript', (e, id, file, abort) =>
    tools.runScript(id, guard.check(file), abort, progress(e))
  )
  ipcMain.handle('tools:importCsv', (e, id, d, t, file, o) =>
    tools.importCsv(id, d, t, guard.check(file), o, progress(e))
  )
  ipcMain.handle('tools:copyDb', (e, srcId, srcDb, dstId, dstDb, o) =>
    tools.copyDatabase(srcId, srcDb, dstId, dstDb, o, progress(e))
  )
  ipcMain.handle('tools:listUsers', (_, id) => tools.listUsers(id))
  ipcMain.handle('tools:userDef', (_, id, user, host) => tools.userDef(id, user, host))
  ipcMain.handle('settings:load', (_, name) => settings.load(name))
  ipcMain.handle('settings:save', (_, name, value) => settings.save(name, value))
  // sync, so the session is on disk before the window goes away
  ipcMain.on('settings:saveSync', (e, name, value) => {
    settings.save(name, value)
    e.returnValue = true
  })
  ipcMain.handle('file:readText', (_, file: string) => readFile(guard.check(file), 'utf8'))
  ipcMain.handle('file:writeText', (_, file: string, text: string) =>
    writeFile(guard.check(file), text, 'utf8')
  )
  ipcMain.handle('file:size', async (_, file: string) => (await stat(guard.check(file))).size)
  // sent by the preload when the user drops files on the window (an event a page script cannot fake)
  ipcMain.on('file:grant', (_, paths: unknown) => {
    if (Array.isArray(paths))
      guard.grant(...paths.filter((p): p is string => typeof p === 'string'))
  })
  ipcMain.on('log:error', (_, message: unknown) => log('error', String(message).slice(0, 2000)))
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    logs: logsDir()
  }))
  ipcMain.handle('app:openLogs', () => {
    mkdirSync(logsDir(), { recursive: true })
    return shell.openPath(logsDir())
  })
  ipcMain.handle('dialog:openAny', async (e, title: string, ext: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)!
    const r = await dialog.showOpenDialog(win, {
      title,
      properties: ['openFile'],
      filters: [
        { name: ext.toUpperCase().replace(',', ' / ') + ' files', extensions: ext.split(',') },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return picked(r.canceled ? '' : r.filePaths[0])
  })
  ipcMain.handle('tools:schemaHtml', (_, id, d, file) => tools.schemaHtml(id, d, guard.check(file)))
  ipcMain.handle('meta:databases', (_, id) => db.databases(id))
  ipcMain.handle('meta:objects', (_, id, d) => db.objects(id, d))
  ipcMain.handle('meta:tables', (_, id, d) => db.tables(id, d))
  ipcMain.handle('meta:columns', (_, id, d, t) => db.columns(id, d, t))
  ipcMain.handle('meta:indexes', (_, id, d, t) => db.indexes(id, d, t))
  ipcMain.handle('meta:chNames', (_, id) => (ch.has(id) ? ch.completionData(id) : null))
  ipcMain.handle('meta:allColumns', (_, id, d) => db.allColumns(id, d))
  ipcMain.handle('dialog:openFile', async (e, title: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)!
    const r = await dialog.showOpenDialog(win, {
      title,
      properties: ['openFile'],
      filters: [
        { name: 'Certificates / keys', extensions: ['pem', 'crt', 'cer', 'key'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return picked(r.canceled ? '' : r.filePaths[0])
  })
  ipcMain.handle('dialog:saveAs', async (e, defaultPath: string, ext: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)!
    const r = await dialog.showSaveDialog(win, {
      defaultPath,
      filters: [
        { name: ext.toUpperCase() + ' files', extensions: [ext] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return picked(r.canceled || !r.filePath ? '' : r.filePath)
  })
  ipcMain.handle('dialog:openSql', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)!
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [
        { name: 'SQL files', extensions: ['sql'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return picked(r.canceled ? '' : r.filePaths[0])
  })
  ipcMain.handle('shell:open', (_, file: string) => {
    // never launch a program: only documents and folders the user chose
    if (isRunnable(guard.check(file)))
      throw new Error('SQLHarbor will not open program files. Open it from Explorer.')
    return shell.openPath(file)
  })
  // BLOB editor: load a file into a cell / save a cell to a file (contents travel as base64)
  ipcMain.handle('dialog:readFile', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)!
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'] })
    return r.canceled ? null : (await readFile(r.filePaths[0])).toString('base64')
  })
  ipcMain.handle('dialog:saveFile', async (e, base64: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)!
    const r = await dialog.showSaveDialog(win, {})
    if (r.canceled || !r.filePath) return false
    await writeFile(r.filePath, Buffer.from(base64, 'base64'))
    return true
  })
}

process.on('uncaughtException', (err) => log('error', `main: ${err.stack ?? err.message}`))
process.on('unhandledRejection', (r) =>
  log('error', `main (promise): ${r instanceof Error ? (r.stack ?? r.message) : String(r)}`)
)

app.whenReady().then(() => {
  electronApp.setAppUserModelId('app.sqlharbor')
  log('info', `start ${app.getVersion()} (${process.platform})`)
  // paths picked in dialogs are remembered between runs, so Ctrl+S on a tab restored from a file still works
  const grantedFile = join(app.getPath('userData'), 'granted-files.json')
  let before: unknown = []
  try {
    before = JSON.parse(readFileSync(grantedFile, 'utf8'))
  } catch {
    /* first run */
  }
  guard = createPathGuard(
    Array.isArray(before) ? before.filter((p): p is string => typeof p === 'string') : [],
    (list) => {
      try {
        writeFileSync(grantedFile, JSON.stringify(list))
      } catch {
        /* not fatal */
      }
    }
  )

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // The default menu's accelerators (Ctrl+W close, Ctrl+Shift+R reload, F11 fullscreen, Ctrl+M minimize)
  // collide with SQLyog's shortcuts, so Windows and Linux have no native menu (the app draws its own).
  // macOS always shows a menu bar and needs an Edit menu for Cmd+C / V / X / A / Z; its Window menu
  // deliberately has no Cmd+W / Cmd+M (the app's keys: disconnect / new connection).
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([
          { role: 'appMenu' },
          { role: 'editMenu' },
          { label: 'Window', submenu: [{ role: 'zoom' }, { role: 'front' }] }
        ])
      : null
  )
  registerIpc()
  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  db.closeAll()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
