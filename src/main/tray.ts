// The icon in the notification area ("hidden icons" by the clock on Windows) that keeps Shortlist running
// after its window is closed. Off in Settings: no icon, and closing the window quits the app as before.
//
// Only on Windows for now: on Linux a tray icon is not guaranteed to exist, and a hidden window with no
// icon would leave the app unreachable. The icon's menu has two items: open the window, quit.
import { app, Menu, nativeImage, Tray } from 'electron'
import { APP_NAME } from '../shared/app-info'
import type { Settings } from '../shared/ipc'
import en from '../renderer/src/locales/en.json'
import icon from '../../build/icon.png?asset'
import { getMainWindow, showMain } from './windows'

let tray: Tray | null = null
let quitting = false

app.on('before-quit', () => {
  quitting = true
})

/** The background icon is available on this system. */
export const trayAvailable = process.platform === 'win32'

/** Is the window going to be hidden instead of closed? (An icon exists to bring it back.) */
export function keepsRunning(): boolean {
  return tray !== null && !quitting
}

/** Creates or removes the icon to match the setting. */
export function applyTray(settings: Pick<Settings, 'runInBackground'>): void {
  if (!trayAvailable) return
  if (!settings.runInBackground) {
    tray?.destroy()
    tray = null
    return
  }
  if (tray) return
  tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 32, height: 32 }))
  tray.setToolTip(APP_NAME)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: en.trayMenu.open.replace('{{name}}', APP_NAME), click: () => showMain() },
      { type: 'separator' },
      { label: en.trayMenu.quit.replace('{{name}}', APP_NAME), click: () => app.quit() }
    ])
  )
  tray.on('click', () => showMain())
}

/** Hides the main window instead of closing it while the icon is there. Returns true if it did. */
export function hideInsteadOfClose(): boolean {
  const win = getMainWindow()
  if (!win || !keepsRunning()) return false
  win.hide()
  return true
}
