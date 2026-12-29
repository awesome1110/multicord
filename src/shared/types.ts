export interface DiscordAccount {
  id: string
  name: string
  partition: string
  createdAt: number
  lastAccessed: number
  /** The Discord profile picture as a data URL, read from the logged-in page. */
  avatar: string | null
  /** CDN URL the avatar was fetched from, used to detect changes. */
  avatarSource: string | null
}

export interface ExtensionEntry {
  id: string
  /** Absolute path of the unpacked extension folder (contains manifest.json). */
  path: string
  name: string
  version: string
  enabled: boolean
}

export interface ExtensionView extends ExtensionEntry {
  /** Set when Electron refused to load the extension. */
  error: string | null
  /** The extension declares a toolbar popup / a settings page we can open in a window. */
  hasPopup: boolean
  hasOptions: boolean
  /** Keyboard shortcuts declared in the manifest, e.g. "Ctrl+Shift+Y \u2013 open popup". */
  shortcuts: string[]
}

export interface Badge {
  /** Unread/mention count parsed from the page title, e.g. "(3) Discord". */
  count: number
  /** Unread without a count, e.g. "• Discord". */
  dot: boolean
}

export interface AppSettings {
  /** Start MultiCord (hidden in the tray) when you sign in to Windows. */
  runAtStartup: boolean
  /** Minimizing or closing hides the window to the system tray instead of exiting. */
  keepInTray: boolean
  /** Show a Windows notification when an account gets new unread messages. */
  notifications: boolean
  /** Sidebar shows only avatars and icons. */
  sidebarCollapsed: boolean
}

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'offline' | 'streaming'

export interface AppState {
  /** Discord presence per account, read from the page. Missing until logged in. */
  statuses: Record<string, PresenceStatus>
  settings: AppSettings & { canAutoStart: boolean }
  accounts: DiscordAccount[]
  activeId: string | null
  badges: Record<string, Badge>
  extensions: ExtensionView[]
}

export type SettingKey = keyof AppSettings

export type ExtensionPage = 'popup' | 'options'

export type Shortcut = 'add' | 'settings'

export interface ActionResult {
  ok: boolean
  error?: string
  canceled?: boolean
}
