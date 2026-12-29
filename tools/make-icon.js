// Renders tools/icon.svg at every Windows icon size and writes assets/icon.png + assets/icon.ico.
// Run with Electron (it provides the canvas):  electron tools/make-icon.js
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const root = path.join(__dirname, '..')

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8')
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await win.loadURL('about:blank')
  const urls = await win.webContents.executeJavaScript(`(async () => {
    const svg = ${JSON.stringify(svg)}
    const img = new Image()
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) })
    return ${JSON.stringify(SIZES)}.map((n) => {
      const c = document.createElement('canvas'); c.width = c.height = n
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'
      g.drawImage(img, 0, 0, n, n)
      return c.toDataURL('image/png')
    })
  })()`)
  const pngs = urls.map((u) => Buffer.from(u.split(',')[1], 'base64'))

  // ICO container holding PNG images (supported since Windows Vista).
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(SIZES.length, 4)
  let offset = 6 + 16 * SIZES.length
  const entries = SIZES.map((n, i) => {
    const e = Buffer.alloc(16)
    e[0] = n === 256 ? 0 : n; e[1] = n === 256 ? 0 : n
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6)
    e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12)
    offset += pngs[i].length
    return e
  })
  fs.writeFileSync(path.join(root, 'assets', 'icon.ico'), Buffer.concat([head, ...entries, ...pngs]))
  fs.writeFileSync(path.join(root, 'assets', 'icon.png'), pngs[pngs.length - 1])
  fs.writeFileSync(path.join(root, 'src', 'renderer', 'logo.png'), pngs[SIZES.indexOf(128)])
  console.log('wrote icon.ico (' + SIZES.join(',') + '), icon.png, logo.png')
  app.quit()
})
