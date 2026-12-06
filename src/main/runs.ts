import { app, type WebContents } from 'electron'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { APP_NAME } from '../shared/app-info'
import { isSetupInput, NO_INPUT_COMMANDS, ONLY_NO_INPUT, RUNNABLE_COMMANDS, type RunnableCommand, type ContinueRun, type RunEvent, type StartRun } from '../shared/engine'
import { Channels, type RunStartResult } from '../shared/ipc'
import { ClaudeCodeRun } from './engine/claude-code'
import { CodexRun } from './engine/codex-cli'
import { AntigravityRun } from './engine/antigravity-acp'
import { newDocs, snapshotDocs } from './doc-files'
import { isScrapeInput } from '../shared/slots'
import { isPageReport } from '../shared/links'
import { SessionCommands } from './session-commands'
import { loadSettings } from './settings'
import { readForRun, recordSpend, runOrigin } from './engine/api-key'
import { ApiKeyRun } from './engine/api-runner'
import { lockedFetch } from './engine/net'
import { mcpHostForRun } from './engine/mcp'
import { readShellAllowList } from './engine/policy'
import { makeAdapter } from './engine/providers'
import type { RunHandle } from './engine/run-handle'
import { appStore } from './app-store'
import { effectiveEngine } from '../shared/api-key'
import { currentWorkspace } from './workspace'

// One run at a time: the commands share LaTeX build files in the workspace.

/**
 * Settings passed to every run on top of the folder's own: hooks off. Headless Claude Code runs a
 * folder's hooks without asking (checked 2026-11-14); the framework has none, so nothing breaks,
 * and a hook added later by an update or someone else's folder never runs from the app.
 * Kept in the app's data folder, rewritten before each run.
 */
function runSettingsFile(): string {
  const file = path.join(app.getPath('userData'), 'run-settings.json')
  writeFileSync(file, JSON.stringify({ disableAllHooks: true }, null, 2))
  return file
}

const MAX_INPUT = 60_000
let current: RunHandle | null = null
const sessions = new SessionCommands()

function emitTo(target: WebContents, command: string | undefined, drafted: () => string[], onKey: boolean): (event: RunEvent) => void {
  return (event) => {
    // "Spent since you added this key": each finished turn's reported cost.
    if (onKey && event.type === 'finished') recordSpend(event.costUsd)
    if (event.type === 'session' && command) sessions.remember(event.sessionId, command)
    // The PDFs this turn wrote, sent just before the turn ends so the job can list them.
    if ((event.type === 'finished' || event.type === 'failed') && !target.isDestroyed()) {
      const files = drafted()
      if (files.length > 0) target.send(Channels.runEvent, { type: 'documents', runId: event.runId, files })
    }
    if (!target.isDestroyed()) target.send(Channels.runEvent, event)
  }
}

function begin(target: WebContents, prompt: string, command: string | undefined, resume?: string): RunStartResult {
  if (current?.running) return { ok: false, reason: 'busy' }
  const ws = currentWorkspace()
  if (!ws?.ok) return { ok: false, reason: 'noWorkspace' }
  const s = loadSettings()
  // The API-key engine: the key is decrypted here, right before the run, and handed only to the
  // adapter that talks to the provider (never to a command the AI runs, never to the screens).
  const engine = effectiveEngine(s.engine)
  const onKey = engine === 'api-key'
  const keyRun = onKey ? readForRun() : null
  if (onKey && !keyRun) return { ok: false, reason: 'noKey' }
  let before = new Map<string, number>()
  try {
    before = snapshotDocs(ws.path)
  } catch {
    // No document list for this turn; the run itself is unaffected.
  }
  const drafted = (): string[] => {
    try {
      return newDocs(ws.path, before)
    } catch {
      return []
    }
  }
  // Auto-approve implies the two "go ahead" settings; the app's hard refusals stay in the policy.
  const acceptEdits = s.autoApprove || !s.askEveryChange
  const allowWeb = s.autoApprove || !s.askWeb
  let run: RunHandle
  if (keyRun) {
    const origin = runOrigin(keyRun)
    const adapter = origin ? makeAdapter(keyRun.provider, keyRun.key, keyRun.baseUrl, lockedFetch(origin)) : null
    if (!adapter) return { ok: false, reason: 'noKey' }
    const store = appStore()
    run = new ApiKeyRun({
      workspace: ws.path,
      appName: APP_NAME,
      adapter,
      model: keyRun.model,
      options: { acceptEdits, allowWeb, autoApprove: s.autoApprove, command, shellAllow: readShellAllowList(ws.path) },
      emit: emitTo(target, command, drafted, true),
      mcp: mcpHostForRun(),
      sessions: {
        load: (id) => store.loadApiSession(ws.path, id),
        save: (id, cmd, data) => void store.saveApiSession(ws.path, id, cmd, data)
      }
    })
  } else if (engine === 'antigravity') {
    // agy's ACP mode asks before commands and web tools, so this app's rules and cards apply to those.
    run = new AntigravityRun({
      workspace: ws.path,
      appName: APP_NAME,
      options: { acceptEdits, allowWeb, command, autoApprove: s.autoApprove, shellAllow: readShellAllowList(ws.path), preference: s.cliConfig.antigravity },
      emit: emitTo(target, command, drafted, false)
    })
  } else if (engine === 'codex') {
    // Codex's own sandbox and approval rules apply; this app's cards can't reach them.
    run = new CodexRun({ workspace: ws.path, appName: APP_NAME, options: { acceptEdits, allowWeb, command, preference: s.cliConfig.codex }, emit: emitTo(target, command, drafted, false) })
  } else {
    run = new ClaudeCodeRun(
      ws.path,
      { acceptEdits, allowWeb, autoApprove: s.autoApprove, command, settingsFile: runSettingsFile(), preference: s.cliConfig['claude-code'] },
      emitTo(target, command, drafted, false)
    )
  }
  current = run
  run.start(prompt, resume)
  return { ok: true, runId: run.runId }
}

export function startRun(target: WebContents, raw: unknown): RunStartResult {
  const req = raw as Partial<StartRun> | null
  if (!req || !(RUNNABLE_COMMANDS as readonly unknown[]).includes(req.command) || typeof req.input !== 'string') {
    return { ok: false, reason: 'badInput' }
  }
  const input = req.input.trim()
  if (input.length > MAX_INPUT) return { ok: false, reason: 'badInput' }
  if (!input && !NO_INPUT_COMMANDS.includes(req.command as RunnableCommand)) return { ok: false, reason: 'badInput' }
  if (req.command === 'apply' && isPageReport(input)) return { ok: false, reason: 'pageReport' }
  if (req.command === 'scrape' && !isScrapeInput(input)) return { ok: false, reason: 'badInput' }
  if (req.command === 'setup' && !isSetupInput(input)) return { ok: false, reason: 'badInput' }
  // /upskill <url> would fetch an address from the screens; /expand takes nothing.
  if (ONLY_NO_INPUT.includes(req.command as RunnableCommand) && input !== '') return { ok: false, reason: 'badInput' }
  return begin(target, input ? `/${req.command} ${input}` : `/${req.command}`, req.command)
}

export function continueRun(target: WebContents, raw: unknown): RunStartResult {
  const req = raw as Partial<ContinueRun> | null
  if (!req || typeof req.sessionId !== 'string' || typeof req.reply !== 'string') return { ok: false, reason: 'badInput' }
  const reply = req.reply.trim()
  if (!reply || reply.length > MAX_INPUT) return { ok: false, reason: 'badInput' }
  return begin(target, reply, sessions.commandFor(req.sessionId), req.sessionId)
}

export function answerPermission(raw: unknown): boolean {
  const req = raw as { requestId?: unknown; allow?: unknown } | null
  if (!current || !req || typeof req.requestId !== 'string' || typeof req.allow !== 'boolean') return false
  return current.answer(req.requestId, req.allow)
}

export function answerQuestion(raw: unknown): boolean {
  const req = raw as { requestId?: unknown; answers?: unknown } | null
  if (!current || !req || typeof req.requestId !== 'string' || typeof req.answers !== 'object' || req.answers === null) return false
  const answers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.answers as Record<string, unknown>)) {
    if (typeof v === 'string' && v.length <= 4000) answers[k] = v
  }
  return current.answerQuestion(req.requestId, answers)
}

export function cancelRun(): void {
  current?.cancel()
}
