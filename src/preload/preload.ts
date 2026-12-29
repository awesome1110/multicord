import { contextBridge, ipcRenderer } from 'electron'
import type { ActionResult, AppState, ExtensionPage, SettingKey, Shortcut } from '../shared/types'

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_event: unknown, value: T) => cb(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  getState: (): Promise<AppState> => ipcRenderer.invoke('state:get'),
  onState: (cb: (state: AppState) => void) => subscribe<AppState>('state', cb),
  onShortcut: (cb: (shortcut: Shortcut) => void) => subscribe<Shortcut>('shortcut', cb),

  setOverlay: (open: boolean): Promise<void> => ipcRenderer.invoke('ui:setOverlay', open),

  setSetting: (key: SettingKey, value: boolean): Promise<ActionResult> => ipcRenderer.invoke('settings:set', key, value),

  addAccount: (name: string): Promise<ActionResult> => ipcRenderer.invoke('account:add', name),
  renameAccount: (id: string, name: string): Promise<ActionResult> => ipcRenderer.invoke('account:rename', id, name),
  switchAccount: (id: string): Promise<ActionResult> => ipcRenderer.invoke('account:switch', id),
  removeAccount: (id: string): Promise<ActionResult> => ipcRenderer.invoke('account:remove', id),
  reloadAccount: (id: string): Promise<ActionResult> => ipcRenderer.invoke('account:reload', id),
  goHome: (id: string): Promise<ActionResult> => ipcRenderer.invoke('account:home', id),
  goHomeAll: (): Promise<ActionResult> => ipcRenderer.invoke('account:homeAll'),
  clearSession: (id: string): Promise<ActionResult> => ipcRenderer.invoke('account:clearSession', id),

  addExtension: (): Promise<ActionResult> => ipcRenderer.invoke('ext:add'),
  openExtensionPage: (id: string, kind: ExtensionPage, accountId: string | null): Promise<ActionResult> => ipcRenderer.invoke('ext:open', id, kind, accountId),
  removeExtension: (id: string): Promise<ActionResult> => ipcRenderer.invoke('ext:remove', id),
  toggleExtension: (id: string, enabled: boolean): Promise<ActionResult> => ipcRenderer.invoke('ext:toggle', id, enabled),
  reloadExtensions: (): Promise<ActionResult> => ipcRenderer.invoke('ext:reload'),
}

contextBridge.exposeInMainWorld('multicord', api)

export type MultiCordApi = typeof api
