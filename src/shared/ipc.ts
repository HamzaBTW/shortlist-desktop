// The only bridge between the screens (renderer) and the main process.
// Everything the screens can ask for is listed here; nothing else is exposed.

import type { ClipOffer } from './clip'
import type { DocFile } from './documents'
import type { NewFolderResult, Region } from './framework'
import type { UpdateStatus } from './updates'
import type { CardSummary } from './profile'
import type { OutcomeStages, SkillReport } from './reports'
import type { ToolCheck } from './health'
import type { DropWaitingResult } from './search'
import type { McpSaveRequest, McpSaveResult, McpServerView, McpTestResult } from './mcp'
import type { KeyInfo, ModelsResult, ProviderId, SaveKeyRequest, SaveKeyResult } from './api-key'
import { cleanCliPreference, RUN_ENGINES, SIGN_IN_ENGINES, type CliConfig, type ContinueRun, type EngineSet, type RunEvent, type SignInEngine, type StartRun } from './engine.ts'
import type { Pick, SearchData } from './search'
import { cleanSlots, DEFAULT_SLOTS, type Slots } from './slots.ts'
import type { TrackerData } from './tracker'

export const THEME_CHOICES = ['system', 'midnight', 'light-relax'] as const
export type ThemeChoice = (typeof THEME_CHOICES)[number]

/** How a fit result is shown: the first block of each section, or everything. */
export const FIT_VIEWS = ['short', 'detail'] as const
export type FitView = (typeof FIT_VIEWS)[number]

export interface Settings {
  theme: ThemeChoice
  guide: boolean
  /**
   * Ask before every file change inside the folder. Off: changes inside the
   * folder go ahead (the folder's own "ask" rules and the app's refusals still apply).
   */
  askEveryChange: boolean
  /** Ask before every web page or web search. Off: reading the web goes ahead. */
  askWeb: boolean
  /**
   * Run commands without asking. Off by default. The app's hard refusals still apply (writes
   * outside the folder, git push, folder deletes, admin commands, the Indeed resume).
   */
  autoApprove: boolean
  /** Short or Detail view of a fit result. */
  fitView: FitView
  /** How many postings each source may add per "Find new jobs" run. */
  slots: Slots
  /** The first-run wizard was finished (or skipped because a folder was already set up). */
  setupDone: boolean
  /** Check GitHub's release list at most once a day and show a notice for a newer version. */
  updateCheck: boolean
  /** The engine that runs the commands. Chosen by the person; never switched automatically. */
  engine: (typeof RUN_ENGINES)[number]
  cliConfig: CliConfig
  /**
   * Start checking a job as soon as one is copied with the browser button and the person comes back to
   * the app (a fit check only; nothing is drafted). Off: the job is offered in Add a job instead.
   */
  autoStartClip: boolean
  /**
   * Keep Shortlist running in the notification area when its window is closed (Windows). The icon's menu opens
   * the window or quits. Off: closing the window quits, as before.
   */
  runInBackground: boolean
  /**
   * Let the browser button start Shortlist and hand it the job (Windows). Writes a small helper launcher and one
   * registry entry per browser under the current user; turning it off removes them. Off by default.
   */
  browserLink: boolean
}

export const DEFAULT_SETTINGS: Settings = { theme: 'system', guide: true, askEveryChange: false, askWeb: true, autoApprove: false, fitView: 'short', slots: DEFAULT_SLOTS, setupDone: false, updateCheck: true, engine: 'claude-code', cliConfig: {}, autoStartClip: true, runInBackground: true, browserLink: false }

export interface AppInfo {
  name: string
  version: string
  /** The short code of the source this build was made from (empty if unknown). */
  build: string
  /** An installed app, not one started from the source folder. */
  packaged: boolean
  platform: 'win32' | 'darwin' | 'linux' | 'other'
}

/** Why a folder is not usable as the workspace. */
export type WorkspaceProblem = 'missing' | 'notFolder' | 'noClaudeMd' | 'noCommands'

export interface WorkspaceStatus {
  path: string
  ok: boolean
  problems: WorkspaceProblem[]
  /** CLAUDE.md no longer holds the template's placeholders. */
  profileFilled: boolean
  hasTracker: boolean
}

export const Channels = {
  appInfo: 'app:info',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  workspaceGet: 'workspace:get',
  workspaceChoose: 'workspace:choose',
  workspaceOpen: 'workspace:open',
  folderChooseEmpty: 'folder:chooseEmpty',
  folderSetup: 'folder:setup',
  updatesStatus: 'updates:status',
  updatesDismiss: 'updates:dismiss',
  profileRead: 'profile:read',
  fileOpen: 'file:open',
  reportsRead: 'reports:read',
  reportsExport: 'reports:export',
  reportsOpenSaved: 'reports:openSaved',
  engineDetect: 'engine:detect',
  engineSignIn: 'engine:signIn',
  apiKeySave: 'apiKey:save',
  apiKeyRemove: 'apiKey:remove',
  apiKeyUse: 'apiKey:use',
  apiKeyModels: 'apiKey:models',
  mcpList: 'mcp:list',
  mcpAdd: 'mcp:add',
  mcpSetEnabled: 'mcp:setEnabled',
  mcpRemove: 'mcp:remove',
  mcpTest: 'mcp:test',
  healthCheck: 'health:check',
  runStart: 'run:start',
  runContinue: 'run:continue',
  runAnswer: 'run:answer',
  runAnswerQuestion: 'run:answerQuestion',
  runCancel: 'run:cancel',
  jobsList: 'jobs:list',
  jobsSave: 'jobs:save',
  jobsDelete: 'jobs:delete',
  trackerRead: 'tracker:read',
  searchRead: 'search:read',
  searchDropWaiting: 'search:dropWaiting',
  picksList: 'picks:list',
  picksSet: 'picks:set',
  picksSetMany: 'picks:set-many',
  openLink: 'link:open',
  clipRead: 'clip:read',
  handoffTake: 'handoff:take',
  clipperReveal: 'clipper:reveal',
  windowShowMain: 'window:showMain',
  browserLinkStatus: 'browserLink:status',
  documentsFor: 'documents:for',
  documentsOpen: 'documents:open',
  outcomeRecord: 'outcome:record',
  /** Main -> screens: progress of the current run. */
  runEvent: 'run:event',
  /** Main -> screens: a job was handed over by the browser button's helper; ask for it with handoffTake. */
  handoffNew: 'handoff:new'
} as const

export type ExportResult = { ok: true; path: string } | { ok: false; reason: 'cancelled' | 'badInput' | 'failed' }

export type RunStartResult = { ok: true; runId: string } | { ok: false; reason: 'busy' | 'noWorkspace' | 'badInput' | 'noKey' | 'pageReport' }

export interface ShortlistApi {
  appInfo(): Promise<AppInfo>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Settings>): Promise<Settings>
  /** The saved folder, checked again now; null if none chosen yet. */
  getWorkspace(): Promise<WorkspaceStatus | null>
  /**
   * Opens the system folder dialog. The folder is saved only if it passes the check.
   * Returns null if the person cancels. The screens never pass a path in.
   */
  chooseWorkspace(): Promise<WorkspaceStatus | null>
  /** Shows the saved folder in Explorer / Finder. */
  openWorkspace(): Promise<void>
  /**
   * "Set up a new folder", part 1: the system folder dialog. Remembers the folder in the main
   * process (the screens never pass a path). null if cancelled; empty false if it holds anything.
   */
  chooseEmptyFolder(): Promise<{ path: string; empty: boolean } | null>
  /** Part 2: copies the framework for that region into the chosen folder, then uses it. */
  setupNewFolder(region: Region): Promise<NewFolderResult>
  /** The update notice: asks GitHub at most once a day, only while the Settings switch is on. */
  updateStatus(): Promise<UpdateStatus>
  /** Closes the notice for that version ("hide until the next version"). */
  dismissUpdate(version: string): Promise<boolean>
  /** The profile files, summarised (headings and placeholder counts only). Read-only. */
  readProfile(): Promise<CardSummary[]>
  /** Opens an allowlisted file (profile files, skills reports) in the person's own app. */
  openFile(rel: string): Promise<boolean>
  /** For Reports: interview stages ticked in outcome.md files, and the newest skills report. Read-only. */
  readReportExtras(): Promise<{ outcomes: Record<string, OutcomeStages>; skills: SkillReport | null }>
  /** "Export my report": asks where to save, then writes the page as PDF or HTML. Never into the folder. */
  exportReport(html: string): Promise<ExportResult>
  /** Opens the report saved last (the main process keeps its path). */
  openSavedReport(): Promise<boolean>
  /** Both engines: is Claude Code installed, recent enough and signed in; is an API key saved? */
  detectEngine(): Promise<EngineSet>
  /**
   * Checks an Anthropic API key (free model-list request) and saves it encrypted. The key goes
   * one way only: it is never sent back to the screens, only its last 4 characters.
   */
  saveApiKey(request: SaveKeyRequest): Promise<SaveKeyResult>
  /** Deletes one provider's saved key (and its spending total). */
  removeApiKey(provider: ProviderId): Promise<KeyInfo>
  /** Makes a saved provider the one that runs commands, optionally with another model. */
  useApiKeyProvider(provider: ProviderId, model?: string): Promise<KeyInfo>
  /** The provider's live model list (uses its saved key; the key stays in the main process). */
  listApiKeyModels(provider: ProviderId): Promise<ModelsResult>
  /** The optional MCP servers the person added (secrets are never included, only `hasSecret`). */
  listMcpServers(): Promise<McpServerView[]>
  addMcpServer(request: McpSaveRequest): Promise<McpSaveResult>
  setMcpEnabled(id: string, enabled: boolean): Promise<McpServerView[]>
  removeMcpServer(id: string): Promise<McpServerView[]>
  /** Starts the server, lists its tools, closes it. */
  testMcpServer(id: string): Promise<McpTestResult>
  /** Opens Claude Code's own sign-in in a terminal window. */
  signInEngine(engine: SignInEngine): Promise<boolean>
  /** Checks the free tools the commands use (Python, Bun, Git, LaTeX, pypdf, Poppler). Never installs. */
  checkComputer(): Promise<ToolCheck[]>
  startRun(request: StartRun): Promise<RunStartResult>
  continueRun(request: ContinueRun): Promise<RunStartResult>
  answerPermission(requestId: string, allow: boolean): Promise<boolean>
  /** answers: question text -> chosen label(s) or the person's own words. */
  answerQuestion(requestId: string, answers: Record<string, string>): Promise<boolean>
  cancelRun(): Promise<void>
  /** Jobs saved for the current folder (the app's own store, not the folder). */
  listJobs(): Promise<unknown[]>
  saveJob(job: unknown): Promise<boolean>
  deleteJob(id: string): Promise<boolean>
  /** The folder's job_search_tracker.csv, read-only. */
  readTracker(): Promise<TrackerData>
  /** Jobs /scrape found and /rank scored (seen_jobs.json, read-only). */
  readSearch(): Promise<SearchData>
  /**
   * Start fresh, for found-but-unranked jobs: closes them with the framework's own
   * tools/scrape_state.py (plain Python, no AI), so the next search doesn't rank them again.
   * Only entries that are still "new" can be closed; anything else is left as it is.
   */
  dropWaiting(keys: string[]): Promise<DropWaitingResult>
  /** "Add to board" / "Hide" decisions on ranked jobs (the app's own store). */
  listPicks(): Promise<Record<string, Pick>>
  setPick(key: string, pick: Pick | null): Promise<boolean>
  /** Sets the same decision on many jobs in one go (one transaction). */
  setPicks(keys: string[], pick: Pick | null): Promise<boolean>
  /** Opens a web link (http/https only) in the person's own browser. */
  openLink(url: string): Promise<boolean>
  /**
   * A job copied with the browser button, if the clipboard holds one right now. The main process
   * looks at the clipboard; only a valid block comes back, anything else the person copied never
   * reaches the screens.
   */
  readClip(): Promise<ClipOffer | null>
  /**
   * The job the browser button's helper handed over (the newest one, once), or null. Only a valid clip
   * ever comes through, exactly as for readClip.
   */
  takeHandoff(): Promise<ClipOffer | null>
  /** Called when a job was handed over; returns a function that stops listening. */
  onHandoff(listener: () => void): () => void
  /** Brings the main window forward (it may be hidden: the small window can be the only one showing). */
  showMainWindow(): Promise<boolean>
  /** Whether the browser entries are really in place (read from the registry), for the Settings switch. */
  browserLinkStatus(): Promise<{ available: boolean; registered: boolean }>
  /** Shows the browser button's folder (the extension to load in the browser). false if it is missing. */
  revealClipper(): Promise<boolean>
  /** The PDFs a job drafted (recorded ones, else matched by company and role). Read-only. */
  documentsFor(request: { paths: string[]; company: string; role: string; hints?: string[] }): Promise<{ files: DocFile[]; byName: boolean }>
  /** Opens a drafted PDF (only inside cv/ or cover_letters/), or shows it in its folder. */
  openDocument(path: string, reveal: boolean): Promise<boolean>
  /** Records a status change with the framework's own tool, no AI. Not ok means: use the /outcome command instead. */
  recordOutcome(request: { company: string; role: string; status: string; date: string; note: string }): Promise<{ ok: boolean; postingMissing?: boolean }>
  /** Subscribe to run progress; returns an unsubscribe function. */
  onRunEvent(listener: (event: RunEvent) => void): () => void
}

/** Keeps only known keys with valid values; anything else is dropped. */
export function cleanSettings(input: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const out: Settings = { ...base, slots: { ...base.slots }, cliConfig: { ...base.cliConfig } }
  if (typeof input !== 'object' || input === null) return out
  const raw = input as Record<string, unknown>
  if (typeof raw.theme === 'string' && (THEME_CHOICES as readonly string[]).includes(raw.theme)) {
    out.theme = raw.theme as ThemeChoice
  }
  if (typeof raw.guide === 'boolean') out.guide = raw.guide
  if (typeof raw.askEveryChange === 'boolean') out.askEveryChange = raw.askEveryChange
  if (typeof raw.askWeb === 'boolean') out.askWeb = raw.askWeb
  if (typeof raw.autoApprove === 'boolean') out.autoApprove = raw.autoApprove
  if (typeof raw.fitView === 'string' && (FIT_VIEWS as readonly string[]).includes(raw.fitView)) out.fitView = raw.fitView as FitView
  if ('slots' in raw) out.slots = cleanSlots(raw.slots, base.slots)
  if (typeof raw.setupDone === 'boolean') out.setupDone = raw.setupDone
  if (typeof raw.updateCheck === 'boolean') out.updateCheck = raw.updateCheck
  if (typeof raw.autoStartClip === 'boolean') out.autoStartClip = raw.autoStartClip
  if (typeof raw.runInBackground === 'boolean') out.runInBackground = raw.runInBackground
  if (typeof raw.browserLink === 'boolean') out.browserLink = raw.browserLink
  if (typeof raw.engine === 'string' && (RUN_ENGINES as readonly string[]).includes(raw.engine)) out.engine = raw.engine as Settings['engine']
  if (raw.cliConfig && typeof raw.cliConfig === 'object' && !Array.isArray(raw.cliConfig)) {
    const config = raw.cliConfig as Record<string, unknown>
    for (const engine of SIGN_IN_ENGINES) {
      if (!Object.hasOwn(config, engine)) continue
      const preference = cleanCliPreference(engine, config[engine])
      if (preference.model || preference.effort) out.cliConfig[engine] = preference
      else delete out.cliConfig[engine]
    }
  }
  return out
}
