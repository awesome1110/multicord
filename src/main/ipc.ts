import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { ActionResult, AppState, SettingKey } from '../shared/types'
import * as accounts from './accounts'
import { extensionError, extensionPages, inspectExtension, newExtensionId, openExtensionPage, syncPartition } from './extensions'
import { getAccounts, getExtensions, saveExtensions } from './store'
import { applyStartupSetting, canAutoStart, getAppSettings, setAppSetting } from './settings'
import { shortcutsFor } from './commands'
import { setTrayUnread } from './tray'
import { updateTaskbarBadge } from './badge'

let getWindow: () => BrowserWindow | null = () => null

function str(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

export function buildState(): AppState {
  return {
    accounts: getAccounts(),
    activeId: accounts.getActiveId(),
    badges: accounts.getBadges(),
    statuses: accounts.getStatuses(),
    settings: { ...getAppSettings(), canAutoStart: canAutoStart() },
    extensions: getExtensions().map((e) => {
      const pages = extensionPages(e)
      return { ...e, error: extensionError(e.id), hasPopup: !!pages.popup, hasOptions: !!pages.options, shortcuts: shortcutsFor(e) }
    }),
  }
}

export function broadcast() {
  const total = Object.values(accounts.getBadges()).reduce((sum, b) => sum + b.count, 0)
  setTrayUnread(total)
  const win = getWindow()
  updateTaskbarBadge(win, total)
  if (win && !win.isDestroyed()) win.webContents.send('state', buildState())
}

/** Syncs every account session with the extension list and reloads pages that need it. */
async function applyExtensions(force = false) {
  let changed = false
  for (const acct of getAccounts()) {
    if (await syncPartition(acct.partition, force)) changed = true
  }
  if (changed) accounts.reloadAllAccounts()
  broadcast()
}

/** Registers every IPC handler once, for the lifetime of the app. */
export function registerIpc(windowGetter: () => BrowserWindow | null) {
  getWindow = windowGetter

  ipcMain.handle('state:get', () => buildState())
  ipcMain.handle('ui:setOverlay', (_e, open: unknown) => accounts.setOverlay(open === true))

  ipcMain.handle('settings:set', (_e, key: unknown, value: unknown): ActionResult => {
    if (key !== 'runAtStartup' && key !== 'keepInTray' && key !== 'notifications' && key !== 'sidebarCollapsed') return { ok: false, error: 'Unknown setting.' }
    setAppSetting(key as SettingKey, value === true)
    if (key === 'runAtStartup') applyStartupSetting()
    if (key === 'sidebarCollapsed') accounts.layout()
    broadcast()
    return { ok: true }
  })

  ipcMain.handle('account:add', (_e, name: unknown) => {
    accounts.addAccount(str(name, 40))
    return { ok: true } satisfies ActionResult
  })
  ipcMain.handle('account:rename', (_e, id: unknown, name: unknown): ActionResult =>
    accounts.renameAccount(str(id), str(name, 40)) ? { ok: true } : { ok: false, error: 'Enter a name.' })
  ipcMain.handle('account:switch', (_e, id: unknown): ActionResult =>
    ({ ok: accounts.setActive(str(id)) }))
  ipcMain.handle('account:remove', async (_e, id: unknown): Promise<ActionResult> =>
    ({ ok: await accounts.removeAccount(str(id)) }))
  ipcMain.handle('account:reload', (_e, id: unknown): ActionResult => {
    accounts.reloadAccount(str(id))
    return { ok: true }
  })
  ipcMain.handle('account:home', (_e, id: unknown): ActionResult => ({ ok: accounts.goHome(str(id)) }))
  ipcMain.handle('account:homeAll', (): ActionResult => {
    accounts.goHomeAll()
    return { ok: true }
  })
  ipcMain.handle('account:clearSession', async (_e, id: unknown): Promise<ActionResult> =>
    ({ ok: await accounts.clearSession(str(id)) }))

  ipcMain.handle('ext:add', async (): Promise<ActionResult> => {
    const win = getWindow()
    const options = { title: 'Select an unpacked extension folder', properties: ['openDirectory' as const] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true }
    const dir = result.filePaths[0]
    if (getExtensions().some((e) => e.path.toLowerCase() === dir.toLowerCase())) {
      return { ok: false, error: 'That extension is already added.' }
    }
    try {
      const info = inspectExtension(dir)
      saveExtensions([...getExtensions(), { id: newExtensionId(), path: dir, enabled: true, ...info }])
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    await applyExtensions()
    return { ok: true }
  })
  ipcMain.handle('ext:open', (_e, id: unknown, kind: unknown, accountId: unknown): ActionResult => {
    const entry = getExtensions().find((x) => x.id === str(id))
    if (!entry) return { ok: false, error: 'Extension not found.' }
    if (kind !== 'popup' && kind !== 'options') return { ok: false, error: 'Unknown page.' }
    const all = getAccounts()
    const acct = all.find((a) => a.id === str(accountId)) ?? all.find((a) => a.id === accounts.getActiveId()) ?? all[0]
    if (!acct) return { ok: false, error: 'Add an account first. Extensions run inside an account.' }
    const error = openExtensionPage(entry, kind, acct.partition)
    return error ? { ok: false, error } : { ok: true }
  })
  ipcMain.handle('ext:remove', async (_e, id: unknown): Promise<ActionResult> => {
    saveExtensions(getExtensions().filter((e) => e.id !== str(id)))
    await applyExtensions()
    return { ok: true }
  })
  ipcMain.handle('ext:toggle', async (_e, id: unknown, enabled: unknown): Promise<ActionResult> => {
    saveExtensions(getExtensions().map((e) => (e.id === str(id) ? { ...e, enabled: enabled === true } : e)))
    await applyExtensions()
    return { ok: true }
  })
  ipcMain.handle('ext:reload', async (): Promise<ActionResult> => {
    await applyExtensions(true)
    accounts.reloadAllAccounts()
    return { ok: true }
  })
}
