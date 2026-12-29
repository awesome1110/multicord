import type { MultiCordApi } from '../preload/preload'
import type { ActionResult, AppState, DiscordAccount, ExtensionView, PresenceStatus } from '../shared/types'

declare global {
  interface Window {
    multicord: MultiCordApi
  }
}

const api = window.multicord

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

let state: AppState = {
  accounts: [],
  activeId: null,
  badges: {},
  statuses: {},
  extensions: [],
  settings: { runAtStartup: false, keepInTray: true, notifications: true, sidebarCollapsed: false, canAutoStart: false },
}
let menuTargetId: string | null = null
let renameTargetId: string | null = null
let confirmResolve: ((ok: boolean) => void) | null = null
let extAccountPick: string | null = null
let menuOverlay = false
let toastOverlay = false

const isCollapsed = () => state.settings.sidebarCollapsed

/**
 * The Discord view is a native layer above this page. Anything that must appear over it
 * (dialogs, and in the narrow collapsed sidebar also menus and error toasts) hides it.
 */
function updateOverlay() {
  void api.setOverlay(openModals.length > 0 || menuOverlay || toastOverlay)
}

/* ---------- Helpers ---------- */

type Child = Node | string | null | false | undefined

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('aria-')) { if (value != null) node.setAttribute(key, String(value)); continue }
    if (value == null || value === false) continue
    if (key === 'class') node.className = String(value)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener)
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children) if (child != null && child !== false) node.append(child)
  return node
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
function toast(message: string, isError = false) {
  // Collapsed, there is no room for toasts beside the Discord view. Show errors by hiding
  // the view briefly; skip routine confirmations, since the action itself is visible.
  if (isCollapsed()) {
    if (!isError) return
    toastOverlay = true
    updateOverlay()
  }
  const t = $('toast')
  t.textContent = message
  t.classList.toggle('error', isError)
  t.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    t.classList.remove('show')
    if (toastOverlay) { toastOverlay = false; updateOverlay() }
  }, isError ? 4500 : 2200)
}

/** Shows a toast for a failed action. Returns true when the action succeeded. */
function check(result: ActionResult, failure = 'Something went wrong.'): boolean {
  if (!result.ok && !result.canceled) toast(result.error ?? failure, true)
  return result.ok
}

function hue(id: string): number {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

function relativeTime(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(ts).toLocaleDateString()
}

/* ---------- Modals ---------- */

const openModals: string[] = []

function openModal(id: string) {
  if (!openModals.includes(id)) openModals.push(id)
  $(id).hidden = false
  updateOverlay()
}

function closeModal(id: string) {
  const i = openModals.indexOf(id)
  if (i !== -1) openModals.splice(i, 1)
  $(id).hidden = true
  if (id === 'confirmModal' && confirmResolve) {
    confirmResolve(false)
    confirmResolve = null
  }
  updateOverlay()
}

function confirmDialog(title: string, text: string, okLabel: string): Promise<boolean> {
  $('confirmTitle').textContent = title
  $('confirmText').textContent = text
  $('confirmOk').textContent = okLabel
  openModal('confirmModal')
  $('confirmOk').focus()
  return new Promise((resolve) => { confirmResolve = resolve })
}

for (const modal of document.querySelectorAll<HTMLElement>('.modal')) {
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeModal(modal.id) })
  modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(modal.id)))
}

/* ---------- Rendering ---------- */

function render() {
  document.body.classList.toggle('collapsed', isCollapsed())
  const toggle = $('toggleSidebar')
  toggle.textContent = isCollapsed() ? '\u00BB' : '\u00AB'
  toggle.setAttribute('aria-label', isCollapsed() ? 'Expand sidebar' : 'Collapse sidebar')
  toggle.title = `${isCollapsed() ? 'Expand' : 'Collapse'} sidebar (Ctrl+\\)`
  renderAccounts()
  renderContent()
  renderExtensions()
  renderSettings()
}

function renderAccounts() {
  const list = $('accounts')
  $('count').textContent = state.accounts.length ? String(state.accounts.length) : ''
  if (state.accounts.length === 0) {
    list.replaceChildren(el('div', { class: 'list-empty' }, 'No accounts yet.'))
    return
  }
  list.replaceChildren(...state.accounts.map(accountRow))
}

const STATUS_LABEL: Record<PresenceStatus, string> = {
  online: 'Online', idle: 'Idle', dnd: 'Do not disturb', offline: 'Offline', streaming: 'Streaming',
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Discord-style status icon: green dot, yellow crescent, red bar-circle, hollow grey ring. */
function statusIcon(status: PresenceStatus): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  const add = (tag: string, attrs: Record<string, string>, parent: Element = svg) => {
    const n = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
    parent.append(n)
    return n
  }
  const hole = (shape: (m: Element) => void) => {
    const mask = add('mask', { id: `st-${status}` }, add('defs', {}))
    add('rect', { width: '16', height: '16', fill: '#fff' }, mask)
    shape(mask)
    return `url(#st-${status})`
  }
  if (status === 'idle') {
    const m = hole((mask) => add('circle', { cx: '4.2', cy: '4.2', r: '5.2', fill: '#000' }, mask))
    add('circle', { cx: '8', cy: '8', r: '8', fill: '#f0b232', mask: m })
  } else if (status === 'dnd') {
    const m = hole((mask) => add('rect', { x: '3.5', y: '6.6', width: '9', height: '2.8', rx: '1.4', fill: '#000' }, mask))
    add('circle', { cx: '8', cy: '8', r: '8', fill: '#f23f43', mask: m })
  } else if (status === 'offline') {
    const m = hole((mask) => add('circle', { cx: '8', cy: '8', r: '4', fill: '#000' }, mask))
    add('circle', { cx: '8', cy: '8', r: '8', fill: '#80848e', mask: m })
  } else {
    add('circle', { cx: '8', cy: '8', r: '8', fill: status === 'streaming' ? '#593695' : '#23a55a' })
  }
  const wrap = el('span', { class: `status status-${status}`, role: 'img', 'aria-label': STATUS_LABEL[status] })
  wrap.append(svg)
  return wrap
}

/** Discord profile picture when known, otherwise a colored initial. */
function avatarFor(acct: DiscordAccount): HTMLElement {
  const initial = (Array.from(acct.name)[0] ?? '?').toUpperCase()
  const node = el('div', { class: 'avatar', style: `background:hsl(${hue(acct.id)} 45% 42%)`, 'aria-hidden': 'true' }, initial)
  if (acct.avatar) {
    const img = el('img', { src: acct.avatar, alt: '', draggable: 'false' })
    img.addEventListener('error', () => img.remove())
    node.replaceChildren(img)
  }
  return node
}

function accountRow(acct: DiscordAccount, index: number): HTMLElement {
  const active = acct.id === state.activeId
  const badge = state.badges[acct.id]
  const status = state.statuses[acct.id]
  const select = () => { void api.switchAccount(acct.id) }

  const openMenu = (x: number, y: number) => showMenu(acct.id, x, y)
  const more = el('button', { class: 'more', 'aria-label': `Options for ${acct.name}`, 'aria-haspopup': 'menu' }, '\u22EF')
  more.addEventListener('click', (e) => {
    e.stopPropagation()
    const r = more.getBoundingClientRect()
    openMenu(r.left, r.bottom + 4)
  })

  const row = el('div', {
    class: `account${active ? ' active' : ''}`,
    role: 'button',
    tabindex: 0,
    title: `${acct.name}${status ? ` \u2013 ${STATUS_LABEL[status]}` : ''}${badge?.count ? ` \u2013 ${badge.count} unread` : ''}${index < 9 ? ` (Ctrl+${index + 1})` : ''}`,
    'aria-pressed': active,
  },
    el('div', { class: 'avatar-wrap' },
      avatarFor(acct),
      status ? statusIcon(status) : null,
      badge?.count
        ? el('span', { class: 'badge', role: 'img', 'aria-label': `${badge.count} unread` }, badge.count > 99 ? '99+' : String(badge.count))
        : badge?.dot ? el('span', { class: 'badge badge-dot', role: 'img', 'aria-label': 'Unread' }) : null),
    el('div', { class: 'account-info' },
      el('div', { class: 'account-name' }, acct.name),
      el('div', { class: 'account-meta' }, badge?.count
        ? `${badge.count} unread`
        : status ? STATUS_LABEL[status]
        : active ? 'Active now' : `Used ${relativeTime(acct.lastAccessed)}`)),
    more,
  )
  row.addEventListener('click', select)
  row.addEventListener('keydown', (e) => {
    if (e.target !== row) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select() }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      const r = row.getBoundingClientRect()
      openMenu(r.left + 20, r.bottom - 8)
    }
  })
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY) })
  return row
}

function renderContent() {
  const content = $('content')
  if (state.activeId) { content.replaceChildren(); return }
  const none = state.accounts.length === 0
  content.replaceChildren(
    el('div', { class: 'welcome' },
      el('div', { class: 'logo', 'aria-hidden': 'true' }, 'M'),
      el('h1', {}, none ? 'Welcome to MultiCord' : 'Choose an account'),
      el('p', {}, none
        ? 'Use several Discord accounts side by side, each with its own login.'
        : 'Pick an account from the sidebar to open Discord.'),
      none ? el('button', { class: 'btn btn-primary', onclick: openAdd }, 'Add your first account') : null,
      none ? el('ul', {},
        el('li', {}, 'Every account is fully isolated'),
        el('li', {}, 'Switch instantly with Ctrl+1 to Ctrl+9'),
        el('li', {}, 'Load Chrome extensions into all accounts')) : null,
    ),
  )
}

function renderSettings() {
  const { settings } = state
  const rows: Array<[HTMLElement, boolean, boolean]> = [
    [$('setTray'), settings.keepInTray, true],
    [$('setNotify'), settings.notifications, true],
    [$('setStartup'), settings.runAtStartup, settings.canAutoStart],
  ]
  for (const [sw, on, enabled] of rows) {
    sw.setAttribute('aria-checked', String(on))
    ;(sw as HTMLButtonElement).disabled = !enabled
  }
  $('startupHint').hidden = settings.canAutoStart
}

function renderExtensions() {
  const list = $('extList')
  if (state.extensions.length === 0) {
    renderExtAccounts()
    list.replaceChildren(el('li', { class: 'ext-empty' }, 'No extensions yet. Add an unpacked extension folder to get started.'))
    return
  }
  list.replaceChildren(...state.extensions.map(extensionRow))
  renderExtAccounts()
}

/** Account whose session the extension pages open in: the picked one, else the active one. */
function extAccountId(): string | null {
  const ids = state.accounts.map((a) => a.id)
  if (extAccountPick && ids.includes(extAccountPick)) return extAccountPick
  return state.activeId ?? ids[0] ?? null
}

function renderExtAccounts() {
  const select = $<HTMLSelectElement>('extAccount')
  $('extAccountRow').hidden = state.accounts.length === 0 || state.extensions.length === 0
  select.replaceChildren(...state.accounts.map((a) => el('option', { value: a.id }, a.name)))
  select.value = extAccountId() ?? ''
}

function extensionRow(ext: ExtensionView): HTMLElement {
  const open = (kind: 'popup' | 'options') => async () => {
    check(await api.openExtensionPage(ext.id, kind, extAccountId()))
  }
  const actions = ext.enabled && !ext.error && (ext.hasOptions || ext.hasPopup)
    ? el('div', { class: 'ext-actions' },
        ext.hasOptions ? el('button', { class: 'btn btn-small', onclick: open('options') }, 'Open settings') : null,
        ext.hasPopup ? el('button', { class: 'btn btn-small', onclick: open('popup') }, 'Open popup') : null)
    : null
  const sw = el('button', {
    class: 'switch',
    role: 'switch',
    'aria-checked': ext.enabled,
    'aria-label': `${ext.enabled ? 'Disable' : 'Enable'} ${ext.name}`,
  })
  sw.addEventListener('click', async () => {
    sw.disabled = true
    check(await api.toggleExtension(ext.id, !ext.enabled))
  })
  const remove = el('button', { class: 'icon-btn', 'aria-label': `Remove ${ext.name}`, title: 'Remove' }, '\u2715')
  remove.addEventListener('click', async () => {
    if (await confirmDialog(`Remove ${ext.name}?`, 'It will be unloaded from every account. Your files are not deleted.', 'Remove')) {
      check(await api.removeExtension(ext.id))
    }
  })
  return el('li', { class: 'ext' },
    el('div', { class: 'ext-icon', 'aria-hidden': 'true' }, (Array.from(ext.name)[0] ?? '?').toUpperCase()),
    el('div', { class: 'ext-info' },
      el('div', { class: 'ext-name' }, ext.name, ext.version ? el('small', {}, `v${ext.version}`) : null),
      el('div', { class: 'ext-path', title: ext.path }, `\u200E${ext.path}`),
      ext.enabled && ext.error ? el('div', { class: 'ext-error' }, `Failed to load: ${ext.error}`) : null,
      ext.enabled && ext.shortcuts.length ? el('div', { class: 'ext-keys' }, ...ext.shortcuts.map((k) => el('span', {}, k))) : null,
      actions),
    sw,
    remove,
  )
}

/* ---------- Context menu ---------- */

const menu = $('ctxMenu')

function showMenu(id: string, x: number, y: number) {
  menuTargetId = id
  menu.hidden = false
  // Native views cover everything right of the sidebar. Expanded, the menu fits inside it;
  // collapsed, it is wider than the sidebar, so hide the view while it is open.
  menuOverlay = isCollapsed()
  updateOverlay()
  const left = isCollapsed() ? x : Math.min(x, 264 - menu.offsetWidth - 6)
  const top = Math.min(y, window.innerHeight - menu.offsetHeight - 6)
  menu.style.left = `${Math.max(6, left)}px`
  menu.style.top = `${Math.max(6, top)}px`
  menu.querySelector<HTMLElement>('button')?.focus()
}

function hideMenu() {
  menu.hidden = true
  menuTargetId = null
  if (menuOverlay) { menuOverlay = false; updateOverlay() }
}

menu.addEventListener('click', (e) => {
  const action = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action
  const id = menuTargetId
  hideMenu()
  if (!action || !id) return
  const acct = state.accounts.find((a) => a.id === id)
  if (!acct) return
  void runMenuAction(action, acct)
})

menu.addEventListener('keydown', (e) => {
  const items = [...menu.querySelectorAll<HTMLElement>('button')]
  const i = items.indexOf(document.activeElement as HTMLElement)
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus() }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus() }
})

async function runMenuAction(action: string, acct: DiscordAccount) {
  if (action === 'rename') {
    renameTargetId = acct.id
    openModal('renameModal')
    const input = $<HTMLInputElement>('renameInput')
    input.value = acct.name
    input.focus()
    input.select()
  } else if (action === 'home') {
    if (check(await api.goHome(acct.id))) toast(`${acct.name} opened discord.com`)
  } else if (action === 'reload') {
    check(await api.reloadAccount(acct.id))
  } else if (action === 'clear') {
    if (await confirmDialog(`Log out of ${acct.name}?`, 'This clears its cookies and storage. Your other accounts are not affected.', 'Log out')) {
      if (check(await api.clearSession(acct.id))) toast(`${acct.name} logged out`)
    }
  } else if (action === 'remove') {
    if (await confirmDialog(`Remove ${acct.name}?`, 'The account and its saved login session will be deleted from this app.', 'Remove')) {
      if (check(await api.removeAccount(acct.id))) toast(`${acct.name} removed`)
    }
  }
}

document.addEventListener('mousedown', (e) => {
  if (!menu.hidden && !menu.contains(e.target as Node)) hideMenu()
})
window.addEventListener('blur', hideMenu)

/* ---------- Dialog actions ---------- */

function openAdd() {
  openModal('addModal')
  const input = $<HTMLInputElement>('acctName')
  input.value = `Account ${state.accounts.length + 1}`
  input.focus()
  input.select()
}

async function confirmAdd() {
  const name = $<HTMLInputElement>('acctName').value.trim()
  if (!name) { toast('Enter a name for the account.', true); return }
  $<HTMLButtonElement>('addConfirm').disabled = true
  const result = await api.addAccount(name)
  $<HTMLButtonElement>('addConfirm').disabled = false
  if (check(result)) closeModal('addModal')
}

async function confirmRename() {
  const name = $<HTMLInputElement>('renameInput').value.trim()
  if (!name) { toast('Enter a name for the account.', true); return }
  if (renameTargetId && check(await api.renameAccount(renameTargetId, name))) {
    closeModal('renameModal')
    toast('Account renamed')
  }
}

$('addAccount').addEventListener('click', openAdd)
$('addConfirm').addEventListener('click', confirmAdd)
$('renameConfirm').addEventListener('click', confirmRename)
$('homeAll').addEventListener('click', async () => {
  const ok = await confirmDialog(
    'Send all accounts to discord.com?',
    'Every account leaves its current page, which interrupts voice calls and unsent messages.',
    'Go to discord.com')
  if (ok && check(await api.goHomeAll())) toast('All accounts opened discord.com')
})
$('extAccount').addEventListener('change', (e) => { extAccountPick = (e.target as HTMLSelectElement).value })
$('toggleSidebar').addEventListener('click', () => {
  void api.setSetting('sidebarCollapsed', !state.settings.sidebarCollapsed)
})
$('setNotify').addEventListener('click', () => {
  void api.setSetting('notifications', !state.settings.notifications)
})
$('setTray').addEventListener('click', () => {
  void api.setSetting('keepInTray', !state.settings.keepInTray)
})
$('setStartup').addEventListener('click', async () => {
  check(await api.setSetting('runAtStartup', !state.settings.runAtStartup))
})
$('openSettings').addEventListener('click', () => openModal('settingsModal'))
$('confirmOk').addEventListener('click', () => {
  const resolve = confirmResolve
  confirmResolve = null
  closeModal('confirmModal')
  resolve?.(true)
})

$('addExt').addEventListener('click', async () => {
  const result = await api.addExtension()
  if (check(result)) toast('Extension added. Reloading your Discord pages\u2026')
})
$('reloadExt').addEventListener('click', async () => {
  if (check(await api.reloadExtensions())) toast('Extensions reloaded')
})

for (const [inputId, action] of [['acctName', confirmAdd], ['renameInput', confirmRename]] as const) {
  $(inputId).addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') void action() })
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (!menu.hidden) hideMenu()
  else if (openModals.length) closeModal(openModals[openModals.length - 1])
})

/* ---------- Boot ---------- */

api.onState((next) => { state = next; render() })
api.onShortcut((shortcut) => {
  if (openModals.length) return
  if (shortcut === 'add') openAdd()
  else if (shortcut === 'settings') openModal('settingsModal')
})
// "Used 5 min ago" labels go stale otherwise.
setInterval(renderAccounts, 60_000)

void api.getState().then((s) => { state = s; render() })
