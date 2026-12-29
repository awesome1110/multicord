import { app } from 'electron'
import type { AppSettings, SettingKey } from '../shared/types'
import { store } from './store'
import type { WindowState } from './store'

export function getAppSettings(): AppSettings {
  const s = store.get('settings') ?? {}
  return {
    runAtStartup: s.runAtStartup ?? false,
    keepInTray: s.keepInTray ?? true,
    notifications: s.notifications ?? true,
    sidebarCollapsed: s.sidebarCollapsed ?? false }
}

export function setAppSetting(key: SettingKey, value: boolean) {
  store.set(`settings.${key}`, value)
}

/** Login items only make sense for an installed app, not `electron .` during development. */
export function canAutoStart(): boolean {
  return app.isPackaged
}

/** Syncs the Windows startup entry with the setting. Startup launches pass --hidden. */
export function applyStartupSetting() {
  if (!canAutoStart()) return
  app.setLoginItemSettings({ openAtLogin: getAppSettings().runAtStartup, args: ['--hidden'] })
}

export function getWindowState(): WindowState | null {
  return store.get('settings.windowState') ?? null
}

export function saveWindowState(state: WindowState) {
  store.set('settings.windowState', state)
}
