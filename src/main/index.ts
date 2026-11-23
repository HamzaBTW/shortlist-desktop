import { app, BrowserWindow, Menu, nativeTheme, session } from 'electron'
import { createHash } from 'node:crypto'
import { userInfo } from 'node:os'
import path from 'node:path'
import { APP_NAME } from '../shared/app-info'
import type { ClipOffer } from '../shared/clip'
import { handoffName } from '../shared/handoff'
import { Channels } from '../shared/ipc'
import icon from '../../build/icon.png?asset'
import { applyNativeTheme, closeStore, registerIpc } from './ipc'
import { registerSchemePrivileges, serveRenderer } from './protocol'
import { APP_ORIGIN, DEV_SERVER_URL, guardWebContents, hardenSession } from './security'
import { loadSettings } from './settings'
import { handoffAddress, setPending, startHandoffServer, type HandoffServer } from './handoff'
import { allowMiniWindow, closeMiniWindow } from './mini-window'
import { applyTray, hideInsteadOfClose } from './tray'
import { getMainWindow, holdMainBack, setMainWindow, showMain, showWhenReady } from './windows'

app.setName(APP_NAME)
app.enableSandbox()
registerSchemePrivileges()
guardWebContents()

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

let handoffServer: HandoffServer | null = null

/**
 * The browser button's helper passes a job over a local pipe (see handoff.ts). The newest job waits for
 * the screens, which open the small second window for it. If the main window has not appeared yet it is
 * held back, so a cold start shows only the small window. With the small window switched off in Settings
 * the job is only waiting on the clipboard (the button always copies it too) and the main window comes forward.
 */
function onHandoff(offer: ClipOffer): void {
  setPending(offer)
  const win = getMainWindow()
  if (!win) return
  if (!loadSettings().autoStartClip) showMain()
  else holdMainBack()
  win.webContents.send(Channels.handoffNew)
}

async function startHandoff(): Promise<void> {
  // A development build gets its own pipe, so it never takes the installed app's.
  const scope = app.isPackaged ? '' : createHash('sha1').update(app.getPath('userData')).digest('hex').slice(0, 10)
  let user = 'user'
  try {
    user = userInfo().username
  } catch {
    // keep the plain name
  }
  const address = handoffAddress(handoffName(user, scope), app.getPath('userData'))
  handoffServer = await startHandoffServer({ address, onOffer: onHandoff })
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: APP_NAME,
    icon,
    // Matches the theme's `bg` token so there is no white flash on start.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f0e0d' : '#f5efe6',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      // The small window is drawn by this window's screens, so they must keep running while it is hidden.
      backgroundThrottling: false
    }
  })
  setMainWindow(win)
  allowMiniWindow(win.webContents)

  win.once('ready-to-show', showWhenReady)
  // With the background icon on, closing the window hides it; the icon's menu quits.
  win.on('close', (event) => {
    if (hideInsteadOfClose()) event.preventDefault()
  })
  win.on('closed', () => {
    closeMiniWindow()
    setMainWindow(null)
  })

  void win.loadURL(DEV_SERVER_URL ?? `${APP_ORIGIN}/index.html`)
}

app.on('second-instance', () => {
  showMain()
})

app.whenReady().then(() => {
  if (!gotLock) return
  if (app.isPackaged) Menu.setApplicationMenu(null)
  hardenSession(session.defaultSession)
  serveRenderer(path.join(__dirname, '../renderer'))
  applyNativeTheme(loadSettings())
  applyTray(loadSettings())
  registerIpc()
  createWindow()
  void startHandoff()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => {
  handoffServer?.close()
  closeStore()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
