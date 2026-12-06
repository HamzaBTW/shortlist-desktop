// What the screens know about AI engines and runs. Engine-neutral on purpose:
// the screens never talk to a specific CLI (design system: Engine interface).
import type { KeyInfo } from './api-key'

export type EngineId = 'claude-code' | 'api-key' | 'codex' | 'antigravity'

export type EngineState =
  | 'checking'
  | 'ready'
  | 'notFound'
  | 'signedOut'
  | 'outdated'
  | 'error'
  /** API-key engine: Claude Code is ready, but no key is saved yet. */
  | 'noKey'

export interface EngineStatus {
  engine: EngineId
  state: EngineState
  version?: string
  minVersion?: string
  availableModels?: { id: string; label: string }[]
  /** API-key engine only: whether a key is saved (never the key itself). */
  key?: KeyInfo
}

/** All four engines, and which one runs the commands (Settings). */
export interface EngineSet {
  active: EngineId
  claudeCode: EngineStatus
  apiKey: EngineStatus
  codex: EngineStatus
  antigravity: EngineStatus
}

export const RUN_ENGINES = ['claude-code', 'api-key', 'codex', 'antigravity'] as const

/** The programs that sign in through their own login (the API-key engine has no program). */
export const SIGN_IN_ENGINES = ['claude-code', 'codex', 'antigravity'] as const
export type SignInEngine = (typeof SIGN_IN_ENGINES)[number]

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export interface CliPreference {
  model?: string
  effort?: EffortLevel
}
export type CliConfig = Partial<Record<SignInEngine, CliPreference>>

export const CLI_EFFORTS: Record<SignInEngine, readonly EffortLevel[]> = {
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh'],
  antigravity: ['low', 'medium', 'high', 'xhigh']
}

export function isCliModel(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 120 && !value.startsWith('-') && !/[^A-Za-z0-9._:/@-]/.test(value)
}

export function isCliEffort(engine: SignInEngine, value: unknown): value is EffortLevel {
  return CLI_EFFORTS[engine].some((level) => level === value)
}

export function cleanCliPreference(engine: SignInEngine, input: unknown): CliPreference {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const { model, effort } = input as Record<string, unknown>
  return {
    ...(isCliModel(model) ? { model } : {}),
    ...(isCliEffort(engine, effort) ? { effort } : {})
  }
}

export function isSignInEngine(v: unknown): v is SignInEngine {
  return typeof v === 'string' && (SIGN_IN_ENGINES as readonly string[]).includes(v)
}

/** The engine that runs the commands. */
export function activeEngine(set: EngineSet): EngineStatus {
  switch (set.active) {
    case 'api-key':
      return set.apiKey
    case 'codex':
      return set.codex
    case 'antigravity':
      return set.antigravity
    default:
      return set.claudeCode
  }
}

/** Commands the screens may start. Anything else is refused by the main process. */
export const RUNNABLE_COMMANDS = ['apply', 'outcome', 'scrape', 'rank', 'setup', 'expand', 'upskill'] as const
/** Commands that run with nothing after them. */
export const NO_INPUT_COMMANDS: readonly RunnableCommand[] = ['scrape', 'rank', 'setup', 'expand', 'upskill']
/** Commands that only ever run with nothing after them (the app's fixed form of each). */
export const ONLY_NO_INPUT: readonly RunnableCommand[] = ['expand', 'upskill']
export type RunnableCommand = (typeof RUNNABLE_COMMANDS)[number]

/** The parts of the profile `/setup --section <name>` can update (the framework's own list). */
export const SETUP_SECTIONS = ['identity', 'education', 'experience', 'skills', 'publications', 'behavioral', 'goals', 'references', 'search'] as const
export type SetupSection = (typeof SETUP_SECTIONS)[number]

/** What may follow /setup: nothing (the full setup) or `--section <name>` from the fixed list. */
export function isSetupInput(input: string): boolean {
  if (input === '') return true
  const m = /^--section ([a-z]+)$/.exec(input)
  return m !== null && (SETUP_SECTIONS as readonly string[]).includes(m[1]!)
}

export interface StartRun {
  command: RunnableCommand
  /** For /apply: a job link or the posting text. For /outcome: company, role and what happened. */
  input: string
}

export interface ContinueRun {
  sessionId: string
  /** The person's reply, e.g. "Yes, proceed". */
  reply: string
}

export interface PermissionAsk {
  requestId: string
  tool: string
  /** Plain-words description: the command, the file, or the address. */
  detail: string
  kind: 'command' | 'write' | 'web' | 'other'
}

export interface QuestionOption {
  label: string
  description: string
}

export interface Question {
  question: string
  header: string
  options: QuestionOption[]
  multiSelect: boolean
}

/** A question the command asks mid-run (Claude Code's AskUserQuestion), shown as a form. */
export interface QuestionAsk {
  requestId: string
  questions: Question[]
}

export type RunEvent =
  | { type: 'started'; runId: string }
  | { type: 'session'; runId: string; sessionId: string }
  | { type: 'tool'; runId: string; tool: string }
  | { type: 'text'; runId: string; text: string }
  | { type: 'permission'; runId: string; ask: PermissionAsk }
  | { type: 'question'; runId: string; ask: QuestionAsk }
  | { type: 'permissionClosed'; runId: string; requestId: string }
  | { type: 'denied'; runId: string; detail: string; reason: string }
  | { type: 'finished'; runId: string; sessionId: string | null; result: string; isError: boolean; costUsd?: number }
  | { type: 'documents'; runId: string; files: string[] }
  | { type: 'failed'; runId: string; message: string }
