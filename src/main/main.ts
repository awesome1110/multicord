import { app, BrowserWindow, Menu, screen } from 'electron'
import path from 'node:path'
import * as accounts from './accounts'
import { migrateLegacyExtension } from './extensions'
import { broadcast, registerIpc } from './ipc'
import { applyStartupSetting, getAppSettings, getWindowState, saveWindowState } from './settings'
import { persistSessions } from './sessions'
import { createTray, iconPath } from './tray'

// Windows ties toast notifications to this id; it matches the installer's appId.
app.setAppUserModelId('com.multicord.app')

let mainWindow: BrowserWindow | null = null
let isQuitting = false
let sessionsSaved = false

/** Launched by the Windows startup entry: stay in the tray instead of showing a window. */
const launchedHidden = process.argv.includes('--hidden')

function showWindow() {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function quit() {
  isQuitting = true
  app.quit()
}

function createWindow() {
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize
  const startHidden = launchedHidden && getAppSettings().keepInTray
  const saved = getWindowState()
  // Only reuse the saved position if it still lands on a connected display.
  const onScreen = saved?.x !== undefined && saved.y !== undefined && screen.getAllDisplays().some((d) => {
    const b = d.workArea
    return saved.x! < b.x + b.width - 100 && saved.x! + saved.width > b.x + 100 &&
      saved.y! < b.y + b.height - 100 && saved.y! + saved.height > b.y + 100
  })
  const win = new BrowserWindow({
    width: Math.min(saved?.width ?? 1280, sw),
    height: Math.min(saved?.height ?? 820, sh),
    ...(onScreen ? { x: saved!.x, y: saved!.y } : {}),
    minWidth: 900,
    minHeight: 600,
    title: 'MultiCord',
    icon: iconPath(),
    backgroundColor: '#1e1f22',
    show: !startHidden,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  mainWindow = win

  // The sidebar UI must never navigate or open windows.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  accounts.attachShortcuts(win.webContents)

  if (process.env.ELECTRON_DEV === '1') {
    void win.loadURL('http://localhost:5173')
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  if (saved?.maximized) win.maximize()

  const remember = () => {
    if (win.isDestroyed() || win.isMinimized() || !win.isVisible()) return
    const maximized = win.isMaximized()
    // While maximized, keep the previous normal size so un-maximizing restores it.
    const b = maximized ? { ...(getWindowState() ?? {}), width: win.getNormalBounds().width, height: win.getNormalBounds().height, x: win.getNormalBounds().x, y: win.getNormalBounds().y } : win.getBounds()
    saveWindowState({ x: b.x, y: b.y, width: b.width ?? 1280, height: b.height ?? 820, maximized })
  }
  let rememberTimer: ReturnType<typeof setTimeout> | undefined
  const rememberSoon = () => { clearTimeout(rememberTimer); rememberTimer = setTimeout(remember, 500) }
  win.on('resize', rememberSoon)
  win.on('move', rememberSoon)
  win.on('resize', accounts.layout)

  // Closing or minimizing hides to the tray. The Discord pages keep running, so
  // notifications and unread counts keep updating. "Quit" in the tray really exits.
  win.on('close', (e) => {
    remember()
    if (!isQuitting && getAppSettings().keepInTray) {
      e.preventDefault()
      win.hide()
    }
  })
  win.on('minimize', () => {
    if (getAppSettings().keepInTray) win.hide()
  })
  win.on('closed', () => {
    accounts.shutdown()
    mainWindow = null
  })

  accounts.init(win, broadcast, (shortcut) => {
    if (!win.isDestroyed()) win.webContents.send('shortcut', shortcut)
  }, showWindow)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    migrateLegacyExtension()
    applyStartupSetting()
    registerIpc(() => mainWindow)
    createTray(showWindow, quit)
    createWindow()
  })

  // Save every account's login before exiting, then quit again for real.
  app.on('before-quit', (e) => {
    isQuitting = true
    if (sessionsSaved) return
    e.preventDefault()
    sessionsSaved = true
    void persistSessions().finally(() => app.quit())
  })
  // Also save regularly, in case Windows ends the session or the app is killed.
  setInterval(() => void persistSessions(), 5 * 60 * 1000).unref()

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else showWindow()
  })
}
