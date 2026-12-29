import Store from 'electron-store'
import type { DiscordAccount, ExtensionEntry } from '../shared/types'

export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

interface Schema {
  accounts: DiscordAccount[]
  settings: {
    extensions?: ExtensionEntry[]
    lastActiveId?: string | null
    runAtStartup?: boolean
    keepInTray?: boolean
    notifications?: boolean
    sidebarCollapsed?: boolean
    windowState?: WindowState
    /** Legacy single-extension setting, migrated into `extensions` on startup. */
    extensionPath?: string | null
  }
}

export const store = new Store<Schema>({
  defaults: { accounts: [], settings: { extensions: [], lastActiveId: null } },
})

export function getAccounts(): DiscordAccount[] {
  const raw = store.get('accounts') ?? []
  // Pick known fields only, so legacy keys (isActive, avatarUrl) are dropped.
  return raw.map((a) => ({
    id: a.id,
    name: a.name,
    partition: a.partition,
    createdAt: a.createdAt,
    lastAccessed: a.lastAccessed,
    avatar: a.avatar ?? null,
    avatarSource: a.avatarSource ?? null,
  }))
}

export function saveAccounts(accounts: DiscordAccount[]) {
  store.set('accounts', accounts)
}

export function getExtensions(): ExtensionEntry[] {
  return store.get('settings.extensions') ?? []
}

export function saveExtensions(list: ExtensionEntry[]) {
  store.set('settings.extensions', list)
}

export function getLastActiveId(): string | null {
  return store.get('settings.lastActiveId') ?? null
}

export function saveLastActiveId(id: string | null) {
  store.set('settings.lastActiveId', id)
}
