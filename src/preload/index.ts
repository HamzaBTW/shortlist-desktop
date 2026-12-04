import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { RunEvent } from '../shared/engine'
import { Channels, type ShortlistApi } from '../shared/ipc'

// The screens get exactly these functions as `window.shortlist`, nothing more.
// No raw ipcRenderer, no Node, no file access.
const api: ShortlistApi = {
  appInfo: () => ipcRenderer.invoke(Channels.appInfo),
  getSettings: () => ipcRenderer.invoke(Channels.settingsGet),
  setSettings: (patch) => ipcRenderer.invoke(Channels.settingsSet, patch),
  getWorkspace: () => ipcRenderer.invoke(Channels.workspaceGet),
  chooseWorkspace: () => ipcRenderer.invoke(Channels.workspaceChoose),
  openWorkspace: () => ipcRenderer.invoke(Channels.workspaceOpen),
  chooseEmptyFolder: () => ipcRenderer.invoke(Channels.folderChooseEmpty),
  setupNewFolder: (region: string) => ipcRenderer.invoke(Channels.folderSetup, region),
  updateStatus: () => ipcRenderer.invoke(Channels.updatesStatus),
  dismissUpdate: (version: string) => ipcRenderer.invoke(Channels.updatesDismiss, version),
  readProfile: () => ipcRenderer.invoke(Channels.profileRead),
  openFile: (rel: string) => ipcRenderer.invoke(Channels.fileOpen, rel),
  readReportExtras: () => ipcRenderer.invoke(Channels.reportsRead),
  exportReport: (html: string) => ipcRenderer.invoke(Channels.reportsExport, html),
  openSavedReport: () => ipcRenderer.invoke(Channels.reportsOpenSaved),
  detectEngine: () => ipcRenderer.invoke(Channels.engineDetect),
  checkComputer: () => ipcRenderer.invoke(Channels.healthCheck),
  signInEngine: (engine) => ipcRenderer.invoke(Channels.engineSignIn, engine),
  saveApiKey: (request) => ipcRenderer.invoke(Channels.apiKeySave, request),
  removeApiKey: (provider) => ipcRenderer.invoke(Channels.apiKeyRemove, provider),
  useApiKeyProvider: (provider, model) => ipcRenderer.invoke(Channels.apiKeyUse, { provider, model }),
  listApiKeyModels: (provider) => ipcRenderer.invoke(Channels.apiKeyModels, provider),
  listMcpServers: () => ipcRenderer.invoke(Channels.mcpList),
  addMcpServer: (request) => ipcRenderer.invoke(Channels.mcpAdd, request),
  setMcpEnabled: (id, enabled) => ipcRenderer.invoke(Channels.mcpSetEnabled, { id, enabled }),
  removeMcpServer: (id) => ipcRenderer.invoke(Channels.mcpRemove, id),
  testMcpServer: (id) => ipcRenderer.invoke(Channels.mcpTest, id),
  startRun: (request) => ipcRenderer.invoke(Channels.runStart, request),
  continueRun: (request) => ipcRenderer.invoke(Channels.runContinue, request),
  answerPermission: (requestId, allow) => ipcRenderer.invoke(Channels.runAnswer, { requestId, allow }),
  answerQuestion: (requestId, answers) => ipcRenderer.invoke(Channels.runAnswerQuestion, { requestId, answers }),
  cancelRun: () => ipcRenderer.invoke(Channels.runCancel),
  listJobs: () => ipcRenderer.invoke(Channels.jobsList),
  saveJob: (job) => ipcRenderer.invoke(Channels.jobsSave, job),
  deleteJob: (id) => ipcRenderer.invoke(Channels.jobsDelete, id),
  readTracker: () => ipcRenderer.invoke(Channels.trackerRead),
  readSearch: () => ipcRenderer.invoke(Channels.searchRead),
  dropWaiting: (keys) => ipcRenderer.invoke(Channels.searchDropWaiting, keys),
  listPicks: () => ipcRenderer.invoke(Channels.picksList),
  setPick: (key, pick) => ipcRenderer.invoke(Channels.picksSet, { key, pick }),
  setPicks: (keys, pick) => ipcRenderer.invoke(Channels.picksSetMany, { keys, pick }),
  openLink: (url) => ipcRenderer.invoke(Channels.openLink, url),
  readClip: () => ipcRenderer.invoke(Channels.clipRead),
  takeHandoff: () => ipcRenderer.invoke(Channels.handoffTake),
  onHandoff: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(Channels.handoffNew, wrapped)
    return () => {
      ipcRenderer.removeListener(Channels.handoffNew, wrapped)
    }
  },
  showMainWindow: () => ipcRenderer.invoke(Channels.windowShowMain),
  browserLinkStatus: () => ipcRenderer.invoke(Channels.browserLinkStatus),
  revealClipper: () => ipcRenderer.invoke(Channels.clipperReveal),
  documentsFor: (request) => ipcRenderer.invoke(Channels.documentsFor, request),
  openDocument: (path, reveal) => ipcRenderer.invoke(Channels.documentsOpen, { path, reveal }),
  recordOutcome: (request) => ipcRenderer.invoke(Channels.outcomeRecord, request),
  onRunEvent: (listener) => {
    const wrapped = (_event: IpcRendererEvent, payload: RunEvent): void => listener(payload)
    ipcRenderer.on(Channels.runEvent, wrapped)
    return () => {
      ipcRenderer.removeListener(Channels.runEvent, wrapped)
    }
  }
}

contextBridge.exposeInMainWorld('shortlist', api)
