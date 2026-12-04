import { execFile } from 'node:child_process'
import type { EngineStatus } from '../../shared/engine.ts'
import { CliRun, spawnSpec, type CliAdapter, type CliOptions, type CliRunDeps, type LineParser, type Parsed } from './cli-run.ts'
import { findCli, parseVersion, versionAtLeast, type CliBinary } from './find.ts'
import { scrubbedEnv } from './tools.ts'

// Engine "Antigravity CLI": the person's own installed `agy`, signed in with their Google account.
// Flags and event shapes were checked live against agy 1.5.23 (2026-12-04): a first turn, a resumed
// turn (same conversation id), a denied tool, and the sign-in listing (`agy models`).

export const ANTIGRAVITY_MIN_VERSION = '1.5.23'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Credential-looking variables are removed; agy keeps its own sign-in where it stores it. */
export const antigravityEnv = (): NodeJS.ProcessEnv => scrubbedEnv()

/**
 * The flags for one turn. Never --dangerously-skip-permissions. Always --sandbox (terminal
 * restrictions on). In headless mode anything that needs a permission is auto-denied:
 *  - "accept edits" on: --mode accept-edits (file edits inside the folder go ahead)
 *  - off: no --mode, agy's own default (every change is asked for, so none is made)
 * The prompt is not here: with --input-format stream-json it goes in through stdin, so `-p=` is
 * empty (a prompt on the command line would show in the process list).
 */
export function antigravityArgs(opts: CliOptions, resume?: string): string[] | null {
  if (resume !== undefined && !ID.test(resume)) return null
  return ['--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', ...(opts.acceptEdits ? ['--mode', 'accept-edits'] : []), ...(resume ? ['--conversation', resume] : []), '-p=']
}

/** One turn's text as the one stdin line agy reads. */
export function antigravityInput(text: string): string {
  return JSON.stringify({ event: 'user', message: { content: text } })
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '')
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

const DENIED = "Antigravity CLI needed to run a command or change a file that it isn't allowed to do on its own here. Turn off \"Ask before every file change\" in Settings to let it edit files in your folder; shell commands can't run in this engine."

/** agy's `--output-format stream-json` lines -> this app's events. */
export function antigravityParser(): LineParser {
  let segment = ''
  let last = ''
  let finished = false
  let sessionSent = false
  const flush = (out: Parsed[]): void => {
    if (!segment.trim()) {
      segment = ''
      return
    }
    last = segment.trim()
    out.push({ kind: 'text', text: last })
    segment = ''
  }
  return {
    line(raw) {
      let m: Record<string, unknown>
      try {
        m = JSON.parse(raw) as Record<string, unknown>
      } catch {
        return [] // a plain notice line
      }
      const out: Parsed[] = []
      switch (m['event']) {
        case 'init': {
          const id = asString(m['conversation_id'])
          if (!sessionSent && ID.test(id)) {
            sessionSent = true
            out.push({ kind: 'session', id })
          }
          break
        }
        case 'step_update': {
          const s = rec(m['step_update'])
          if (s['step_type'] === 'agent_response') {
            // Text comes in pieces; the paragraph is shown when that step is done.
            segment += asString(s['text_delta'])
            if (s['state'] === 'DONE') flush(out)
          } else if (s['step_type'] === 'tool' && s['state'] === 'ACTIVE') {
            flush(out)
            out.push({ kind: 'tool', tool: asString(s['tool_name']).slice(0, 80) || 'tool' })
          }
          break
        }
        case 'result': {
          flush(out)
          finished = true
          const r = rec(m['result'])
          const response = asString(r['response']).trim()
          const denied = Array.isArray(r['denied_actions']) && r['denied_actions'].length > 0
          if (r['status'] !== 'SUCCESS') out.push({ kind: 'error', message: asString(r['error']).slice(0, 300) || 'Antigravity CLI could not finish this turn.' })
          else if (!response && denied) out.push({ kind: 'done', result: DENIED, isError: true })
          else out.push({ kind: 'done', result: response || last, isError: false })
          break
        }
      }
      return out
    },
    end() {
      const out: Parsed[] = []
      if (finished) return out
      flush(out)
      return out
    }
  }
}

export const antigravityAdapter: CliAdapter = {
  label: 'Antigravity CLI',
  find: (workspace) => findCli('agy', workspace),
  args: antigravityArgs,
  env: antigravityEnv,
  parser: () => antigravityParser(),
  stdin: antigravityInput
}

export class AntigravityRun extends CliRun {
  constructor(deps: CliRunDeps) {
    super(antigravityAdapter, deps)
  }
}

// ---- detection ----

function version(bin: CliBinary): Promise<string | null> {
  const s = spawnSpec(bin, ['--version'])
  return new Promise((resolve) => {
    execFile(s.file, s.args, { env: antigravityEnv(), timeout: 30_000, windowsHide: true }, (err, stdout) => resolve(err ? null : parseVersion(stdout)))
  })
}

/** Signed in = `agy models` lists models (it needs the account). Only that answer is used. */
function listsModels(bin: CliBinary): Promise<boolean> {
  const s = spawnSpec(bin, ['models'])
  return new Promise((resolve) => {
    execFile(s.file, s.args, { env: antigravityEnv(), timeout: 30_000, windowsHide: true, maxBuffer: 200_000 }, (err, stdout) => resolve(!err && /\S\t\S/.test(stdout)))
  })
}

export async function detectAntigravity(workspace: string | null): Promise<EngineStatus> {
  const base: EngineStatus = { engine: 'antigravity', state: 'notFound', minVersion: ANTIGRAVITY_MIN_VERSION }
  const bin = findCli('agy', workspace)
  if (!bin) return base
  const v = await version(bin)
  if (!v) return { ...base, state: 'error' }
  if (!versionAtLeast(v, ANTIGRAVITY_MIN_VERSION)) return { ...base, state: 'outdated', version: v }
  return { ...base, state: (await listsModels(bin)) ? 'ready' : 'signedOut', version: v }
}
