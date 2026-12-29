import { BrowserWindow, session } from 'electron'
import type { ExtensionEntry, ExtensionPage } from '../shared/types'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { store, getExtensions, saveExtensions } from './store'

/** partition -> (our entry id -> Electron's extension id) */
const loaded = new Map<string, Map<string, string>>()
/** entry id -> last load error */
const errors = new Map<string, string>()

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function resolveName(dir: string, manifest: any): string {
  const raw = String(manifest.name ?? path.basename(dir))
  const match = /^__MSG_(.+)__$/.exec(raw)
  if (!match) return raw
  const locale = String(manifest.default_locale ?? 'en')
  try {
    const messages = readJson(path.join(dir, '_locales', locale, 'messages.json'))
    const key = Object.keys(messages).find((k) => k.toLowerCase() === match[1].toLowerCase())
    const text = key && messages[key]?.message
    if (text) return String(text)
  } catch {
    /* fall through to the folder name */
  }
  return path.basename(dir)
}

/** Validates an unpacked extension folder and reads its display name and version. */
export function inspectExtension(dir: string): { name: string; version: string } {
  const manifestPath = path.join(dir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error('No manifest.json found. Choose the unpacked extension folder, the one that contains manifest.json.')
  }
  let manifest: any
  try {
    manifest = readJson(manifestPath)
  } catch {
    throw new Error('manifest.json is not valid JSON.')
  }
  if (manifest.manifest_version !== 2 && manifest.manifest_version !== 3) {
    throw new Error('Unsupported manifest_version (expected 2 or 3).')
  }
  return { name: resolveName(dir, manifest), version: String(manifest.version ?? '') }
}

export function electronExtensionId(partition: string, entryId: string): string | null {
  return loaded.get(partition)?.get(entryId) ?? null
}

const PRELOAD = path.join(__dirname, '../preload/ext-commands.js')
const preloadRegistered = new Set<string>()

/** Adds the chrome.commands shim to extension workers and pages in this session, once. */
function registerCommandShim(partition: string) {
  if (preloadRegistered.has(partition)) return
  preloadRegistered.add(partition)
  const ses = session.fromPartition(partition)
  try {
    ses.registerPreloadScript({ type: 'service-worker', filePath: PRELOAD })
    ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD })
  } catch (err) {
    console.error('[multicord] could not register the chrome.commands shim:', err)
  }
}

export function extensionError(entryId: string): string | null {
  return errors.get(entryId) ?? null
}

export function newExtensionId(): string {
  return randomUUID()
}

/**
 * Makes one account session match the enabled extension list.
 * Returns true when something was loaded or unloaded (pages must reload to see it).
 * `force` unloads everything first, which re-reads extension files from disk.
 */
export async function syncPartition(partition: string, force = false): Promise<boolean> {
  if (force) pagesCache.clear()
  registerCommandShim(partition)
  const ses = session.fromPartition(partition)
  let map = loaded.get(partition)
  if (!map) {
    map = new Map()
    loaded.set(partition, map)
  }
  const wanted = getExtensions().filter((e) => e.enabled)
  let changed = false

  for (const [entryId, extId] of [...map]) {
    if (force || !wanted.some((w) => w.id === entryId)) {
      try { ses.extensions.removeExtension(extId) } catch { /* already gone */ }
      map.delete(entryId)
      changed = true
    }
  }

  for (const entry of wanted) {
    if (map.has(entry.id)) continue
    try {
      const ext = await ses.extensions.loadExtension(entry.path, { allowFileAccess: true })
      map.set(entry.id, ext.id)
      errors.delete(entry.id)
      changed = true
    } catch (err) {
      const existing = ses.extensions.getAllExtensions().find((x) => x.path === entry.path)
      if (existing) {
        map.set(entry.id, existing.id)
        errors.delete(entry.id)
      } else {
        errors.set(entry.id, err instanceof Error ? err.message : String(err))
      }
    }
  }
  return changed
}

export function forgetPartition(partition: string) {
  loaded.delete(partition)
}

/** Moves the old single `extensionPath` setting into the extension list. */
export function migrateLegacyExtension() {
  const legacy = store.get('settings')?.extensionPath
  if (!legacy) return
  const list = getExtensions()
  if (!list.some((e) => e.path === legacy)) {
    try {
      const info = inspectExtension(legacy)
      list.push({ id: newExtensionId(), path: legacy, enabled: true, ...info })
      saveExtensions(list)
    } catch {
      /* the old path is gone or invalid; drop it */
    }
  }
  store.set('settings.extensionPath', null)
}

/* ---------- Extension pages (popup / options) ---------- */

interface Pages { popup: string | null; options: string | null }
const pagesCache = new Map<string, Pages>()

function cleanPage(value: unknown): string | null {
  return typeof value === 'string' && value ? value.replace(/^\/+/, '') : null
}

/** Which pages an extension declares, read from its manifest (cached until a forced reload). */
export function extensionPages(entry: ExtensionEntry): Pages {
  const cached = pagesCache.get(entry.path)
  if (cached) return cached
  let pages: Pages = { popup: null, options: null }
  try {
    const m = readJson(path.join(entry.path, 'manifest.json'))
    pages = {
      popup: cleanPage(m.action?.default_popup ?? m.browser_action?.default_popup ?? m.page_action?.default_popup),
      options: cleanPage(m.options_ui?.page ?? m.options_page),
    }
  } catch {
    /* unreadable manifest: no pages */
  }
  pagesCache.set(entry.path, pages)
  return pages
}

const pageWindows = new Map<string, BrowserWindow>()

/**
 * Opens an extension's popup or settings page in its own window, inside one account's
 * session. Each account has its own copy of an extension's data, so the account matters.
 */
export function openExtensionPage(entry: ExtensionEntry, kind: ExtensionPage, partition: string): string | null {
  const file = extensionPages(entry)[kind]
  if (!file) return kind === 'popup' ? 'This extension has no popup.' : 'This extension has no settings page.'
  const extId = loaded.get(partition)?.get(entry.id)
  if (!extId) return 'The extension is not loaded in that account. Enable it, or wait for the account to finish loading.'

  const key = `${partition}|${entry.id}|${kind}`
  const existing = pageWindows.get(key)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return null
  }

  const popup = kind === 'popup'
  const win = new BrowserWindow({
    width: popup ? 420 : 1000,
    height: popup ? 620 : 720,
    minWidth: 300,
    minHeight: 300,
    title: `${entry.name}${popup ? '' : ' \u2013 settings'}`,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: { partition, contextIsolation: true, nodeIntegration: false },
  })
  win.removeMenu()
  pageWindows.set(key, win)
  win.on('closed', () => pageWindows.delete(key))
  void win.loadURL(`chrome-extension://${extId}/${file}`).catch(() => undefined)
  return null
}

export function closeExtensionPages() {
  for (const win of pageWindows.values()) if (!win.isDestroyed()) win.destroy()
  pageWindows.clear()
}
