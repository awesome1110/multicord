import { session, webContents } from 'electron'
import type { Input } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { ExtensionEntry } from '../shared/types'
import { electronExtensionId, extensionPages, openExtensionPage } from './extensions'
import { getExtensions } from './store'

interface Command {
  entry: ExtensionEntry
  name: string
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  /** KeyboardEvent.code of the main key, e.g. "KeyY", "F5", "Comma". */
  code: string
}

const NAMED_CODES: Record<string, string> = {
  comma: 'Comma', period: 'Period', space: 'Space', home: 'Home', end: 'End',
  pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert', delete: 'Delete',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', tab: 'Tab',
}

function keyToCode(token: string): string | null {
  const t = token.trim()
  if (/^[a-z]$/i.test(t)) return `Key${t.toUpperCase()}`
  if (/^[0-9]$/.test(t)) return `Digit${t}`
  if (/^f([1-9]|1[0-2])$/i.test(t)) return t.toUpperCase()
  return NAMED_CODES[t.toLowerCase()] ?? null
}

/** Parses Chrome's "Ctrl+Shift+Y" format. */
function parseShortcut(text: string): Omit<Command, 'entry' | 'name'> | null {
  const parts = text.split('+').map((p) => p.trim()).filter(Boolean)
  const key = parts.pop()
  const code = key ? keyToCode(key) : null
  if (!code) return null
  const mods = new Set(parts.map((p) => p.toLowerCase()))
  return {
    ctrl: mods.has('ctrl') || mods.has('control'),
    alt: mods.has('alt'),
    shift: mods.has('shift'),
    meta: mods.has('command') || mods.has('search'),
    code,
  }
}

const manifestCache = new Map<string, Command[]>()

/** Shortcuts an extension suggests in its manifest `commands` block (Windows variant first). */
function commandsOf(entry: ExtensionEntry): Command[] {
  const cached = manifestCache.get(entry.path)
  if (cached) return cached
  const found: Command[] = []
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(entry.path, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''))
    for (const [name, def] of Object.entries<any>(manifest.commands ?? {})) {
      const raw = def?.suggested_key
      const text: unknown = typeof raw === 'string' ? raw : raw?.windows ?? raw?.default
      const parsed = typeof text === 'string' ? parseShortcut(text) : null
      if (parsed && !def?.global) found.push({ entry, name, ...parsed })
    }
  } catch {
    /* unreadable manifest: no shortcuts */
  }
  manifestCache.set(entry.path, found)
  return found
}

export function clearCommandCache() {
  manifestCache.clear()
}

export function matchExtensionCommand(input: Input): Command | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat) return null
  for (const entry of getExtensions()) {
    if (!entry.enabled) continue
    for (const c of commandsOf(entry)) {
      if (c.code === input.code && c.ctrl === input.control && c.alt === input.alt &&
          c.shift === input.shift && c.meta === input.meta) return c
    }
  }
  return null
}

/** Sends the command to the extension's background worker or page in this account's session. */
async function deliver(partition: string, command: Command): Promise<boolean> {
  const extId = electronExtensionId(partition, command.entry.id)
  if (!extId) return false
  const ses = session.fromPartition(partition)
  let delivered = false
  try {
    const worker = await ses.serviceWorkers.startWorkerForScope(`chrome-extension://${extId}/`)
    worker.send('multicord:command', command.name)
    delivered = true
  } catch {
    /* no service worker: the extension may use a background page instead */
  }
  for (const wc of webContents.getAllWebContents()) {
    if (wc.session === ses && wc.getURL().startsWith(`chrome-extension://${extId}/`)) {
      wc.send('multicord:command', command.name)
      delivered = true
    }
  }
  return delivered
}

/**
 * Runs a matched shortcut. Returns false when nothing can handle it, so the key can still
 * reach Discord. "_execute_action" shortcuts open the extension's popup.
 */
export async function runExtensionCommand(command: Command, partition: string): Promise<boolean> {
  if (command.name.startsWith('_execute_')) {
    if (!extensionPages(command.entry).popup) return false
    return openExtensionPage(command.entry, 'popup', partition) === null
  }
  return deliver(partition, command)
}

function formatKeys(c: Command): string {
  const key = c.code.replace(/^Key|^Digit/, '').replace(/^Arrow/, '')
  return [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', c.meta && 'Meta', key].filter(Boolean).join('+')
}

/** Shortcuts an extension declares, for display in settings. */
export function shortcutsFor(entry: ExtensionEntry): string[] {
  return commandsOf(entry).map((c) => {
    const what = c.name.startsWith('_execute_') ? 'open popup' : c.name
    return `${formatKeys(c)} \u2013 ${what}`
  })
}
