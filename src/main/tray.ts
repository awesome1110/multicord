import { app, Menu, nativeImage, Tray } from 'electron'
import path from 'node:path'

let tray: Tray | null = null

export function iconPath(): string {
  return app.isPackaged
    ? path.join(path.dirname(process.execPath), 'assets', 'icon.png')
    : path.join(__dirname, '../../assets/icon.png')
}

export function createTray(onOpen: () => void, onQuit: () => void) {
  if (tray) return
  const image = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 })
  tray = new Tray(image)
  tray.setToolTip('MultiCord')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open MultiCord', click: onOpen },
    { type: 'separator' },
    { label: 'Quit', click: onQuit },
  ]))
  tray.on('click', onOpen)
}

export function setTrayUnread(total: number) {
  tray?.setToolTip(total > 0 ? `MultiCord \u2013 ${total} unread` : 'MultiCord')
}
