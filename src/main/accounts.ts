import { BrowserWindow, Notification, WebContentsView, net, session, shell } from 'electron'
import type { Input, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Badge, DiscordAccount, PresenceStatus, Shortcut } from '../shared/types'
import { getAccounts, saveAccounts, getLastActiveId, saveLastActiveId } from './store'
import { syncPartition, forgetPartition, closeExtensionPages } from './extensions'
import { getAppSettings, setAppSetting } from './settings'
import { matchExtensionCommand, runExtensionCommand } from './commands'
import { iconPath } from './tray'

export const DISCORD_URL = 'https://discord.com'
export const SIDEBAR_WIDTH = 264
export const SIDEBAR_WIDTH_COLLAPSED = 72
const DISCORD_HOSTS = ['discord.com', 'discordapp.com', 'discord.gg']

let win: BrowserWindow | null = null
let notify: () => void = () => undefined
let onActivate: () => void = () => undefined
let emitShortcut: (s: Shortcut) => void = () => undefined

/** One live Discord page per account. All stay loaded; only the active one is visible. */
const views = new Map<string, WebContentsView>()
const badges = new Map<string, Badge>()
const statuses = new Map<string, PresenceStatus>()
const avatarTimers = new Map<string, ReturnType<typeof setInterval>>()
let activeId: string | null = null
let overlayOpen = false

export function getActiveId() {
  return activeId
}

export function getStatuses(): Record<string, PresenceStatus> {
  return Object.fromEntries(statuses)
}

export function getBadges(): Record<string, Badge> {
  return Object.fromEntries(badges)
}

function isDiscordUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && DISCORD_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))
  } catch {
    return false
  }
}

function viewBounds() {
  const [w, h] = win!.getContentSize()
  const sidebar = getAppSettings().sidebarCollapsed ? SIDEBAR_WIDTH_COLLAPSED : SIDEBAR_WIDTH
  return { x: sidebar, y: 0, width: Math.max(0, w - sidebar), height: h }
}

export function layout() {
  if (!win || win.isDestroyed()) return
  const bounds = viewBounds()
  for (const [id, view] of views) {
    view.setBounds(bounds)
    view.setVisible(id === activeId && !overlayOpen)
  }
}

/** Native views draw above page HTML, so hide the active one while a dialog is open. */
export function setOverlay(open: boolean) {
  overlayOpen = open
  layout()
}

/** Keyboard shortcuts, wired to every webContents because the Discord views take focus. */
export function attachShortcuts(wc: WebContents) {
  wc.on('before-input-event', (event, input: Input) => {
    if (input.type !== 'keyDown') return
    // A shortcut an extension declares wins over the app's own, so extension keys always work.
    const hit = matchExtensionCommand(input)
    const partition = getAccounts().find((a) => a.id === activeId)?.partition
    if (hit && partition) {
      void runExtensionCommand(hit, partition).then((handled) => {
        if (!handled) console.debug('[multicord] shortcut has no handler:', hit.entry.name, hit.name)
      })
      event.preventDefault()
      return
    }
    if (!(input.control || input.meta) || input.alt) return
    const ids = getAccounts().map((a) => a.id)
    if (/^[1-9]$/.test(input.key)) {
      const id = ids[Number(input.key) - 1]
      if (id) { event.preventDefault(); setActive(id) }
    } else if (input.key === 'Tab') {
      event.preventDefault()
      cycle(input.shift ? -1 : 1)
    } else if (input.key.toLowerCase() === 'h' && input.shift) {
      event.preventDefault()
      if (activeId) goHome(activeId)
    } else if (input.key.toLowerCase() === 'n' && !input.shift) {
      event.preventDefault()
      emitShortcut('add')
    } else if (input.code === 'Backslash' && !input.shift) {
      event.preventDefault()
      setAppSetting('sidebarCollapsed', !getAppSettings().sidebarCollapsed)
      layout()
      notify()
    } else if (input.key === ',') {
      event.preventDefault()
      emitShortcut('settings')
    }
  })
}

const CLICK_MARKER = '__multicord:notification-click'
const SHOWN_MARKER = '__multicord:notification-shown'

/**
 * Discord shows its own Windows toasts, which keep working while MultiCord sits in the
 * tray. A click only calls window.focus() in the page, which cannot reopen a hidden
 * window, so report clicks to the main process through a console marker.
 */
const NOTIFICATION_HOOK = `(() => {
  if (window.__multicordHooked) return
  window.__multicordHooked = true
  const Native = window.Notification
  function Hooked(title, options) {
    const n = new Native(title, options)
    console.debug('${SHOWN_MARKER}')
    n.addEventListener('click', () => console.debug('${CLICK_MARKER}'))
    return n
  }
  Hooked.prototype = Native.prototype
  Object.defineProperty(Hooked, 'permission', { get: () => Native.permission })
  Hooked.requestPermission = Native.requestPermission.bind(Native)
  window.Notification = Hooked
})()`

/**
 * Reads the logged-in user's avatar and presence from Discord's user panel (bottom-left).
 * Class names are hashed but keep a stable "panels" prefix; the user's own avatar is the
 * last one in it. The status icon is an SVG rect masked with "svg-mask-status-<name>".
 */
const PROBE_SCRIPT = `(() => {
  const imgs = [...document.querySelectorAll('[class*="panels"] img[src*="avatars/"]')]
  const img = imgs[imgs.length - 1]
  const rects = [...document.querySelectorAll('[class*="panels"] rect[mask*="status"]')]
  const rect = rects[rects.length - 1]
  return JSON.stringify({
    src: img ? img.src : null,
    mask: rect ? rect.getAttribute('mask') : null,
    fill: rect ? rect.getAttribute('fill') : null,
  })
})()`

const STATUS_BY_FILL: Record<string, PresenceStatus> = {
  '#23a55a': 'online', '#f0b232': 'idle', '#f23f43': 'dnd', '#80848e': 'offline', '#593695': 'streaming',
}

function parseStatus(mask: unknown, fill: unknown): PresenceStatus | null {
  const m = /status-(online|idle|dnd|offline|invisible|streaming)/.exec(String(mask ?? ''))
  if (m) return m[1] === 'invisible' ? 'offline' : (m[1] as PresenceStatus)
  return STATUS_BY_FILL[String(fill ?? '').toLowerCase()] ?? null
}

function setStatus(id: string, status: PresenceStatus | null) {
  if (statuses.get(id) === (status ?? undefined)) return
  if (status) statuses.set(id, status)
  else statuses.delete(id)
  notify()
}

const AVATAR_HOSTS = ['cdn.discordapp.com', 'media.discordapp.net']

function normalizeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' || !AVATAR_HOSTS.includes(u.hostname) || !u.pathname.includes('/avatars/')) return null
    u.search = '?size=128'
    return u.toString()
  } catch {
    return null
  }
}

async function refreshAvatar(id: string) {
  const view = views.get(id)
  if (!view) return
  const wc = view.webContents
  if (wc.isDestroyed() || wc.isLoading()) return
  let url: string | null
  try {
    const probe = JSON.parse(await wc.executeJavaScript(PROBE_SCRIPT))
    setStatus(id, parseStatus(probe.mask, probe.fill))
    url = normalizeAvatarUrl(probe.src)
  } catch {
    return
  }
  if (!url || getAccounts().find((a) => a.id === id)?.avatarSource === url) return
  try {
    const res = await net.fetch(url)
    const type = res.headers.get('content-type') ?? ''
    if (!res.ok || !type.startsWith('image/')) return
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > 1_000_000) return
    const avatar = `data:${type};base64,${bytes.toString('base64')}`
    // Re-read: the account may have been removed or renamed while the image downloaded.
    saveAccounts(getAccounts().map((a) => (a.id === id ? { ...a, avatar, avatarSource: url } : a)))
    notify()
  } catch (err) {
    console.error('[multicord] avatar fetch failed:', err)
  }
}

/** A notification was clicked: bring MultiCord forward on the account it came from. */
function openFromNotification(id: string) {
  setActive(id)
  onActivate()
}

/** When each account's Discord page last showed its own toast, to avoid showing two. */
const lastPageToast = new Map<string, number>()
const lastOwnToast = new Map<string, number>()
const liveToasts = new Set<Notification>()

/**
 * Shows a Windows notification for new unread messages. Discord's own toast is preferred
 * since it has the message text, but it only appears if Discord's desktop notifications
 * are on, so wait briefly and fall back to a MultiCord toast when none was shown.
 */
function notifyUnread(id: string, prev: Badge | undefined, next: Badge) {
  const gained = next.count > (prev?.count ?? 0) || (next.count === 0 && next.dot && !prev?.dot && !prev?.count)
  if (!gained || !getAppSettings().notifications || !Notification.isSupported()) return
  setTimeout(() => {
    const acct = getAccounts().find((a) => a.id === id)
    const current = badges.get(id)
    if (!acct || !current) return
    const watching = !!win && win.isVisible() && win.isFocused() && activeId === id
    const now = Date.now()
    if (watching || now - (lastPageToast.get(id) ?? 0) < 6000 || now - (lastOwnToast.get(id) ?? 0) < 3000) return
    lastOwnToast.set(id, now)
    const body = current.count > 0
      ? `${current.count} unread ${current.count === 1 ? 'notification' : 'notifications'}`
      : 'New messages'
    const toast = new Notification({ title: acct.name, body, icon: iconPath() })
    liveToasts.add(toast) // keep a reference so it is not collected before it is clicked
    toast.on('click', () => openFromNotification(id))
    toast.on('close', () => liveToasts.delete(toast))
    console.log(`[multicord] notification: ${acct.name} \u2013 ${body}`)
    toast.show()
  }, 1500)
}

function updateBadge(id: string, title: string) {
  const match = /^\((\d+)\)/.exec(title)
  const next: Badge = { count: match ? Number(match[1]) : 0, dot: !match && title.startsWith('\u2022') }
  const prev = badges.get(id)
  if (prev && prev.count === next.count && prev.dot === next.dot) return
  if (next.count === 0 && !next.dot) badges.delete(id)
  else badges.set(id, next)
  notify()
  notifyUnread(id, prev, next)
}

function createView(acct: DiscordAccount) {
  if (!win) return
  const view = new WebContentsView({
    webPreferences: {
      partition: acct.partition,
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  view.setBackgroundColor('#313338')
  const wc = view.webContents
  wc.setWindowOpenHandler(({ url }) => {
    if (isDiscordUrl(url)) void wc.loadURL(url).catch(() => undefined)
    else if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  wc.on('page-title-updated', (_e, title) => updateBadge(acct.id, title))
  // Discord renders after load, and the user may log in later, so keep checking.
  setTimeout(() => void refreshAvatar(acct.id), 4000)
  avatarTimers.set(acct.id, setInterval(() => void refreshAvatar(acct.id), 5000))
  wc.on('dom-ready', () => { void wc.executeJavaScript(NOTIFICATION_HOOK).catch(() => undefined) })
  wc.on('console-message', (event) => {
    if (event.message === SHOWN_MARKER) {
      lastPageToast.set(acct.id, Date.now())
      return
    }
    if (event.message === CLICK_MARKER) openFromNotification(acct.id)
  })
  attachShortcuts(wc)
  view.setVisible(false)
  win.contentView.addChildView(view)
  views.set(acct.id, view)
  view.setBounds(viewBounds())

  // Load extensions first so content scripts are present on the very first page load.
  void syncPartition(acct.partition)
    .catch((err) => console.error('[multicord] extension sync failed:', err))
    .then(() => wc.isDestroyed() ? undefined : wc.loadURL(DISCORD_URL))
    .catch(() => undefined)
}

function destroyView(id: string) {
  const view = views.get(id)
  if (!view) return
  views.delete(id)
  badges.delete(id)
  statuses.delete(id)
  clearInterval(avatarTimers.get(id))
  avatarTimers.delete(id)
  try { win?.contentView.removeChildView(view) } catch { /* window already gone */ }
  if (!view.webContents.isDestroyed()) view.webContents.close()
}

export function init(
  window: BrowserWindow,
  onChange: () => void,
  onShortcut: (s: Shortcut) => void,
  onNotificationClick: () => void,
) {
  win = window
  notify = onChange
  onActivate = onNotificationClick
  emitShortcut = onShortcut
  const accounts = getAccounts()
  for (const acct of accounts) createView(acct)
  const last = getLastActiveId()
  setActive(accounts.find((a) => a.id === last)?.id ?? accounts[0]?.id ?? null)
}

export function shutdown() {
  closeExtensionPages()
  for (const id of [...views.keys()]) destroyView(id)
  activeId = null
  overlayOpen = false
  win = null
}

export function setActive(id: string | null): boolean {
  if (id !== null && !views.has(id)) return false
  activeId = id
  saveLastActiveId(id)
  if (id) {
    saveAccounts(getAccounts().map((a) => (a.id === id ? { ...a, lastAccessed: Date.now() } : a)))
  }
  layout()
  if (id) views.get(id)!.webContents.focus()
  notify()
  return true
}

function cycle(delta: number) {
  const ids = getAccounts().map((a) => a.id)
  if (ids.length < 2) return
  const i = activeId ? ids.indexOf(activeId) : -1
  setActive(ids[(i + delta + ids.length) % ids.length])
}

export function addAccount(name: string): DiscordAccount {
  const accounts = getAccounts()
  const id = randomUUID()
  const now = Date.now()
  const acct: DiscordAccount = {
    id,
    name: name.trim().slice(0, 40) || `Account ${accounts.length + 1}`,
    partition: `persist:discord-${id}`,
    createdAt: now,
    lastAccessed: now,
    avatar: null,
    avatarSource: null,
  }
  saveAccounts([...accounts, acct])
  createView(acct)
  setActive(id)
  return acct
}

export function renameAccount(id: string, name: string): boolean {
  const trimmed = name.trim().slice(0, 40)
  const accounts = getAccounts()
  if (!trimmed || !accounts.some((a) => a.id === id)) return false
  saveAccounts(accounts.map((a) => (a.id === id ? { ...a, name: trimmed } : a)))
  notify()
  return true
}

async function wipeSession(partition: string) {
  const ses = session.fromPartition(partition)
  try {
    await ses.clearStorageData()
    await ses.clearCache()
  } catch (err) {
    console.error('[multicord] failed to clear session data:', err)
  }
}

export async function removeAccount(id: string): Promise<boolean> {
  const accounts = getAccounts()
  const index = accounts.findIndex((a) => a.id === id)
  if (index === -1) return false
  const [removed] = accounts.splice(index, 1)
  saveAccounts(accounts)
  destroyView(id)
  forgetPartition(removed.partition)
  if (activeId === id) setActive(accounts[index]?.id ?? accounts[index - 1]?.id ?? null)
  else notify()
  await wipeSession(removed.partition)
  return true
}

export function reloadAccount(id: string) {
  const view = views.get(id)
  if (view && !view.webContents.isDestroyed()) view.webContents.reload()
}

/** Navigates one account's page to https://discord.com, whatever it was showing. */
export function goHome(id: string): boolean {
  const view = views.get(id)
  if (!view || view.webContents.isDestroyed()) return false
  void view.webContents.loadURL(DISCORD_URL).catch(() => undefined)
  return true
}

export function goHomeAll() {
  for (const id of views.keys()) goHome(id)
}

export function reloadAllAccounts() {
  for (const id of views.keys()) reloadAccount(id)
}

/** Logs this account out by wiping its storage, then loads Discord once. */
export async function clearSession(id: string): Promise<boolean> {
  const acct = getAccounts().find((a) => a.id === id)
  const view = views.get(id)
  if (!acct || !view) return false
  await wipeSession(acct.partition)
  // Logged out: drop the old profile picture until the next login shows a new one.
  saveAccounts(getAccounts().map((a) => (a.id === id ? { ...a, avatar: null, avatarSource: null } : a)))
  statuses.delete(id)
  notify()
  if (!view.webContents.isDestroyed()) {
    view.webContents.stop()
    void view.webContents.loadURL(DISCORD_URL).catch(() => undefined)
  }
  return true
}
