import { app, BrowserWindow, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron'
import { safeWebLink } from './links'
import { readClipOffer, revealClipper } from './clip'
import { takePending } from './handoff'
import { APP_NAME } from '../shared/app-info'
import { Channels, type AppInfo, type Settings } from '../shared/ipc'
import { isAppUrl } from './security'
import { loadSettings, saveSettings } from './settings'
import { chooseEmptyFolder, chooseWorkspace, currentWorkspace, openWorkspace, setupNewFolder } from './workspace'
import { detectAll } from './engine/claude-code'
import { openSignIn } from './engine/sign-in'
import { isSignInEngine } from '../shared/engine'
import { keyInfo, modelsFor, removeKey, saveKey, useProvider } from './engine/api-key'
import { dropWaiting } from './scrape-drop'
import { mcpAdd, mcpList, mcpRemove, mcpSetEnabled, mcpTest } from './engine/mcp'
import { effectiveEngine } from '../shared/api-key'
import { checkComputer, defaultDeps } from './health'
import { dismissUpdate, updateStatus } from './updates'
import { readProfile, realInside } from './profile'
import { readReportExtras } from './reports'
import { exportReport, openLastReport } from './report-export'
import { isOpenablePath } from '../shared/profile'
import { answerPermission, answerQuestion, cancelRun, continueRun, startRun } from './runs'
import { documentsFor } from './doc-files'
import { openDoc } from './documents'
import { cleanRequest, recordOutcome } from './outcome-record'
import { appStore, closeAppStore } from './app-store'
import { readTracker } from './tracker'
import { emptySearch, readSeen } from './seen'
import { applyBrowserLink, browserLinkAvailable, browserLinkRegistered } from './browser-link'
import { applyTray } from './tray'
import { showMain } from './windows'
import path from 'node:path'

/** Only the app's own screens may call in; anything else is refused. */
function handle<T>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => T): void {
  ipcMain.handle(channel, (event, ...args) => {
    const url = event.senderFrame?.url ?? ''
    if (!isAppUrl(url)) throw new Error('Refused: unknown sender')
    return fn(event, ...args)
  })
}

export function applyNativeTheme(settings: Settings): void {
  nativeTheme.themeSource =
    settings.theme === 'system' ? 'system' : settings.theme === 'midnight' ? 'dark' : 'light'
}

const jobs = appStore

export function closeStore(): void {
  closeAppStore()
}

/** The saved folder, only when it still passes the check. */
function workspacePath(): string | null {
  const ws = currentWorkspace()
  return ws?.ok ? ws.path : null
}

export function registerIpc(): void {
  handle(Channels.appInfo, (): AppInfo => {
    const p = process.platform
    return {
      name: APP_NAME,
      version: app.getVersion(),
      build: typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : '',
      packaged: app.isPackaged,
      platform: p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
    }
  })

  handle(Channels.settingsGet, () => loadSettings())

  handle(Channels.settingsSet, async (_event, patch) => {
    const before = loadSettings()
    let next = saveSettings(patch)
    applyNativeTheme(next)
    applyTray(next)
    if (next.browserLink !== before.browserLink) {
      // The switch stays on only if the browser entries really went in; the screen reads the result back.
      if (!(await applyBrowserLink(next.browserLink)) && next.browserLink) next = saveSettings({ browserLink: false })
    }
    return next
  })
  handle(Channels.browserLinkStatus, async () => ({ available: browserLinkAvailable, registered: await browserLinkRegistered() }))

  handle(Channels.workspaceGet, () => currentWorkspace())
  handle(Channels.workspaceChoose, (event) => chooseWorkspace(BrowserWindow.fromWebContents(event.sender)))
  handle(Channels.workspaceOpen, () => openWorkspace())
  handle(Channels.folderChooseEmpty, (event) => chooseEmptyFolder(BrowserWindow.fromWebContents(event.sender)))
  handle(Channels.folderSetup, (_event, region) => setupNewFolder(region))
  handle(Channels.updatesStatus, () => updateStatus())
  handle(Channels.updatesDismiss, (_event, version) => dismissUpdate(version))
  handle(Channels.profileRead, () => {
    const ws = workspacePath()
    return ws ? readProfile(ws) : []
  })
  handle(Channels.reportsRead, () => {
    const ws = workspacePath()
    return ws ? readReportExtras(ws) : { outcomes: {}, skills: null }
  })
  handle(Channels.reportsExport, (event, html) => exportReport(BrowserWindow.fromWebContents(event.sender), html))
  handle(Channels.reportsOpenSaved, () => openLastReport())
  // A separate channel from the PDF one: only the allowlisted files, only inside the folder.
  handle(Channels.fileOpen, async (_event, rel) => {
    const ws = workspacePath()
    if (!ws || !isOpenablePath(rel)) return false
    const real = realInside(ws, rel)
    return real ? (await shell.openPath(real)) === '' : false
  })

  handle(Channels.engineDetect, () => detectAll(effectiveEngine(loadSettings().engine), keyInfo(), workspacePath()))
  handle(Channels.apiKeySave, (_event, key) => saveKey(key))
  handle(Channels.apiKeyRemove, (_event, provider) => removeKey(provider))
  handle(Channels.apiKeyUse, (_event, raw) => {
    const req = raw as { provider?: unknown; model?: unknown } | null
    return useProvider(req?.provider, req?.model)
  })
  handle(Channels.apiKeyModels, (_event, provider) => modelsFor(provider))
  handle(Channels.mcpList, () => mcpList())
  handle(Channels.mcpAdd, (_event, request) => mcpAdd(request))
  handle(Channels.mcpSetEnabled, (_event, raw) => {
    const req = raw as { id?: unknown; enabled?: unknown } | null
    return mcpSetEnabled(req?.id, req?.enabled)
  })
  handle(Channels.mcpRemove, (_event, id) => mcpRemove(id))
  handle(Channels.mcpTest, (_event, id) => mcpTest(id))
  // Which program to sign in to comes from the screens, so it is checked against the fixed list.
  handle(Channels.engineSignIn, (_event, engine) => (isSignInEngine(engine) ? openSignIn(engine, workspacePath()) : false))
  // The folder is passed only so nothing inside it is mistaken for a real program.
  handle(Channels.healthCheck, () => checkComputer(defaultDeps(currentWorkspace()?.path ?? null)))
  handle(Channels.runStart, (event, request) => startRun(event.sender, request))
  handle(Channels.runContinue, (event, request) => continueRun(event.sender, request))
  handle(Channels.runAnswer, (_event, answer) => answerPermission(answer))
  handle(Channels.runAnswerQuestion, (_event, answer) => answerQuestion(answer))
  handle(Channels.runCancel, () => cancelRun())

  handle(Channels.jobsList, () => {
    const ws = workspacePath()
    return ws ? jobs().listJobs(ws) : []
  })
  handle(Channels.jobsSave, (_event, job) => {
    const ws = workspacePath()
    return ws ? jobs().saveJob(ws, job) : false
  })
  handle(Channels.jobsDelete, (_event, id) => {
    const ws = workspacePath()
    return ws ? jobs().deleteJob(ws, id) : false
  })
  handle(Channels.trackerRead, () => {
    const ws = workspacePath()
    return ws ? readTracker(ws) : { found: false, rows: [] }
  })
  handle(Channels.searchDropWaiting, (_event, keys) => {
    const ws = workspacePath()
    return ws ? dropWaiting(ws, keys) : { ok: false, reason: 'unavailable' }
  })
  handle(Channels.searchRead, () => {
    const ws = workspacePath()
    if (!ws) return emptySearch()
    return readSeen(ws, new Set(readTracker(ws).rows.map((r) => r.matchKey)))
  })
  handle(Channels.openLink, async (_event, raw) => {
    const url = safeWebLink(raw)
    if (!url) return false
    await shell.openExternal(url)
    return true
  })
  handle(Channels.clipRead, () => readClipOffer())
  handle(Channels.handoffTake, () => takePending())
  handle(Channels.clipperReveal, () => revealClipper())
  handle(Channels.windowShowMain, () => showMain())
  handle(Channels.outcomeRecord, async (_event, raw) => {
    const ws = workspacePath()
    const req = cleanRequest(raw)
    if (!ws || !req) return { ok: false }
    const r = await recordOutcome(ws, req)
    return r.ok ? { ok: true, postingMissing: r.postingMissing } : { ok: false }
  })
  handle(Channels.documentsFor, (_event, raw) => {
    const ws = workspacePath()
    const req = raw as { paths?: unknown; company?: unknown; role?: unknown; hints?: unknown } | null
    return ws && req ? documentsFor(ws, { paths: req.paths, company: req.company, role: req.role, hints: req.hints }) : { files: [], byName: false }
  })
  handle(Channels.documentsOpen, (_event, raw) => {
    const ws = workspacePath()
    const req = raw as { path?: unknown; reveal?: unknown } | null
    return ws && req ? openDoc(ws, req.path, req.reveal) : false
  })
  handle(Channels.picksList, () => {
    const ws = workspacePath()
    return ws ? jobs().listPicks(ws) : {}
  })
  handle(Channels.picksSet, (_event, raw) => {
    const ws = workspacePath()
    const req = raw as { key?: unknown; pick?: unknown } | null
    return ws && req ? jobs().setPick(ws, req.key, req.pick ?? null) : false
  })
  handle(Channels.picksSetMany, (_event, raw) => {
    const ws = workspacePath()
    const req = raw as { keys?: unknown; pick?: unknown } | null
    return ws && req ? jobs().setPicks(ws, req.keys, req.pick ?? null) : false
  })
}
