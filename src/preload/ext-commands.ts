/**
 * Preload for extension service workers and extension pages. Electron has no
 * chrome.commands API, so extensions that call chrome.commands.onCommand.addListener()
 * would get "undefined". This adds a minimal version and lets the main process fire it
 * when the user presses the extension's shortcut.
 */
import { contextBridge, ipcRenderer } from 'electron'

// Extension service workers have no `location` in the preload context, so a missing
// location means "worker"; pages must be on a chrome-extension: URL. Discord pages are skipped.
const loc = (globalThis as { location?: { protocol: string } }).location
const isExtensionContext = loc === undefined || loc.protocol === 'chrome-extension:'

if (isExtensionContext) {
  contextBridge.executeInMainWorld({
    func: () => {
      const g = globalThis as any
      const install = (chromeObj: any) => {
        if (!chromeObj || chromeObj.commands) return
        const listeners = new Set<(command: string, tab?: unknown) => void>()
        chromeObj.commands = {
          onCommand: {
            addListener: (fn: (command: string) => void) => { listeners.add(fn) },
            removeListener: (fn: (command: string) => void) => { listeners.delete(fn) },
            hasListener: (fn: (command: string) => void) => listeners.has(fn),
          },
          getAll: (cb?: (cmds: unknown[]) => void) => {
            const list: unknown[] = []
            if (cb) cb(list)
            return Promise.resolve(list)
          },
        }
        g.__multicordFireCommand = (name: string) => {
          for (const fn of [...listeners]) {
            try { fn(name, undefined) } catch (err) { console.error('[multicord] command handler failed', err) }
          }
        }
      }
      if (g.chrome) {
        install(g.chrome)
      } else {
        // The extension API object may appear after the preload runs.
        let value: unknown
        Object.defineProperty(g, 'chrome', {
          configurable: true,
          get: () => value,
          set: (v) => { value = v; install(v) },
        })
      }
    },
  })

  ipcRenderer.on('multicord:command', (_event, name: string) => {
    contextBridge.executeInMainWorld({
      func: (n: string) => { (globalThis as any).__multicordFireCommand?.(n) },
      args: [name],
    })
  })
}
