// The compact window: a second window of the app, kept small and on top in the corner of the screen.
//
// The main screens open it with window.open('about:blank', MINI_FRAME) and draw into it, so there is still
// one set of jobs, runs and settings and nothing to keep in step between two windows. It is the ONLY
// window the app lets open: nothing else may call window.open, and only one compact window exists at a
// time. It has no preload and no way to reach the main process by itself; it is sandboxed like the main one.
import { BrowserWindow, nativeTheme, screen, type WebContents } from 'electron'
import { APP_NAME } from '../shared/app-info'
import { MINI_FRAME, MINI_SIZE, miniBounds } from '../shared/mini'
import icon from '../../build/icon.png?asset'
import { getMainWindow, mainWasShown, showMain } from './windows'

let mini: BrowserWindow | null = null

/** Lets the main window's screens open the compact window, and nothing else. */
export function allowMiniWindow(main: WebContents): void {
  main.setWindowOpenHandler((details) => {
    const host = getMainWindow()
    const alive = mini !== null && !mini.isDestroyed()
    if (details.frameName !== MINI_FRAME || details.url !== 'about:blank' || alive || !host) return { action: 'deny' }
    const area = screen.getDisplayMatching(host.getBounds()).workArea
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...miniBounds(area),
        minWidth: MINI_SIZE.minWidth,
        minHeight: MINI_SIZE.minHeight,
        show: false,
        title: APP_NAME,
        icon,
        alwaysOnTop: true,
        // No taskbar button of its own: the app's icon always means the main window, and this one stays on top.
        // It cannot be minimized, so it can never be lost without a button to bring it back.
        skipTaskbar: true,
        minimizable: false,
        autoHideMenuBar: true,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f0e0d' : '#f5efe6',
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false }
      }
    }
  })
  main.on('did-create-window', (child) => {
    mini = child
    child.setAlwaysOnTop(true, 'floating')
    // Shown without taking the keyboard from the browser the job came from.
    child.once('ready-to-show', () => child.showInactive())
    child.on('closed', () => {
      mini = null
      // The app was started by a job from the browser and its main window never appeared: when the small
      // window goes, the app has nothing left on screen, so bring the main window up instead of leaving it hidden.
      const host = getMainWindow()
      if (host && !mainWasShown()) showMain()
    })
  })
}

/** Closes the compact window (the app is closing, or its main window was). */
export function closeMiniWindow(): void {
  if (mini && !mini.isDestroyed()) mini.destroy()
  mini = null
}
