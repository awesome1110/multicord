import { nativeImage } from 'electron'
import type { BrowserWindow, NativeImage } from 'electron'

/** 3x5 pixel digits, one string per row, so the badge needs no fonts or image files. */
const GLYPHS: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '001', '001', '001'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  '+': ['000', '010', '111', '010', '000'],
}

const SIZE = 32 // drawn at 2x; Windows shows the overlay at 16x16 logical pixels
const RED = [0xda, 0x37, 0x3c]

/** Draws a red circle with the count in white. Counts above 99 show as "99+". */
export function renderBadge(count: number): NativeImage {
  const text = count > 99 ? '99+' : String(Math.max(0, Math.floor(count)))
  const scale = text.length === 1 ? 5 : text.length === 2 ? 3 : 2
  const gap = scale >= 3 ? 2 : 1
  const buf = Buffer.alloc(SIZE * SIZE * 4) // BGRA, premultiplied, as Windows expects

  const c = SIZE / 2
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c)
      const a = Math.min(1, Math.max(0, c - d)) // soft edge
      const i = (y * SIZE + x) * 4
      buf[i] = Math.round(RED[2] * a)
      buf[i + 1] = Math.round(RED[1] * a)
      buf[i + 2] = Math.round(RED[0] * a)
      buf[i + 3] = Math.round(255 * a)
    }
  }

  const textW = text.length * 3 * scale + (text.length - 1) * gap
  const textH = 5 * scale
  const x0 = Math.round((SIZE - textW) / 2)
  const y0 = Math.round((SIZE - textH) / 2)
  text.split('').forEach((ch, n) => {
    GLYPHS[ch].forEach((row, gy) => {
      row.split('').forEach((bit, gx) => {
        if (bit !== '1') return
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const px = x0 + n * (3 * scale + gap) + gx * scale + dx
            const py = y0 + gy * scale + dy
            const i = (py * SIZE + px) * 4
            buf[i] = buf[i + 1] = buf[i + 2] = buf[i + 3] = 255
          }
        }
      })
    })
  })
  return nativeImage.createFromBitmap(buf, { width: SIZE, height: SIZE, scaleFactor: 2 })
}

let lastTotal = -1
let lastWindow: BrowserWindow | null = null

/** Shows the total unread count on the taskbar button, or clears it at zero. */
export function updateTaskbarBadge(win: BrowserWindow | null, total: number) {
  if (!win || win.isDestroyed()) return
  if (total === lastTotal && win === lastWindow) return
  lastTotal = total
  lastWindow = win
  if (total > 0) win.setOverlayIcon(renderBadge(total), `${total} unread`)
  else win.setOverlayIcon(null, '')
}
