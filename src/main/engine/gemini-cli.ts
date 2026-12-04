import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EngineStatus } from '../../shared/engine.ts'
import { CliRun, spawnSpec, type CliAdapter, type CliOptions, type CliRunDeps, type LineParser, type Parsed } from './cli-run.ts'
import { findCli, parseVersion, versionAtLeast, type CliBinary } from './find.ts'
import { scrubbedEnv } from './tools.ts'

// Engine "Gemini CLI": the person's own installed `gemini`, signed in with their Google account.
// Flags are from `gemini --help` and the event shapes from the program's own source (gemini-cli
// 0.71.1, 2026-12-04). A live run could not be checked: the CLI on the development machine was
// not signed in, so the output formats below are read from its code, not seen on a real turn.

export const GEMINI_MIN_VERSION = '0.71.0'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Credential-looking variables are removed, so only the Google sign-in the person set up is used. */
export const geminiEnv = (): NodeJS.ProcessEnv => scrubbedEnv()

/**
 * The flags for one turn. Never --yolo and never --approval-mode yolo. In this headless mode a tool
 * that would need approval is simply not run:
 *  - default: nothing that changes anything goes ahead
 *  - auto_edit (when "accept edits" is on): file edits inside the folder go ahead; shell commands still don't
 * The workspace is not marked trusted (no --skip-trust), so the folder's own Gemini settings and
 * hooks are not loaded. The prompt is not here; it goes in through stdin, and `-p` carries one
 * harmless word (no spaces, so cmd.exe can't mangle it).
 */
export function geminiArgs(opts: CliOptions, resume?: string): string[] | null {
  if (resume !== undefined && !UUID.test(resume)) return null
  return ['--output-format', 'stream-json', '--approval-mode', opts.acceptEdits ? 'auto_edit' : 'default', ...(resume ? ['--resume', resume] : []), '-p', 'Proceed']
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '')
const SIGN_IN_PROMPT = /authentication page|Do you want to continue\?|visit the following url|enter the authorization code/i

/** Gemini CLI's `--output-format stream-json` lines -> this app's events. */
export function geminiParser(): LineParser {
  let segment = ''
  let last = ''
  let lastError = ''
  let finished = false
  const flush = (out: Parsed[]): void => {
    if (!segment.trim()) return
    last = segment
    out.push({ kind: 'text', text: segment })
    segment = ''
  }
  return {
    line(raw) {
      let m: Record<string, unknown>
      try {
        m = JSON.parse(raw) as Record<string, unknown>
      } catch {
        // Not JSON: a banner, or the sign-in question (it would wait for a browser forever).
        return SIGN_IN_PROMPT.test(raw) ? [{ kind: 'signedOut' }] : []
      }
      const out: Parsed[] = []
      switch (m['type']) {
        case 'init':
          if (UUID.test(asString(m['session_id']))) out.push({ kind: 'session', id: asString(m['session_id']) })
          break
        case 'message':
          // Assistant text arrives in pieces; it is shown as one paragraph when it ends.
          if (m['role'] === 'assistant') segment += asString(m['content'])
          break
        case 'tool_use':
          flush(out)
          out.push({ kind: 'tool', tool: asString(m['tool_name']).slice(0, 80) || 'tool' })
          break
        case 'error':
          lastError = asString(m['message']).slice(0, 300)
          break
        case 'result': {
          flush(out)
          finished = true
          if (m['status'] === 'success') out.push({ kind: 'done', result: last, isError: false })
          else out.push({ kind: 'error', message: asString((m['error'] as Record<string, unknown> | undefined)?.['message']) || lastError || 'Gemini could not finish this turn.' })
          break
        }
      }
      return out
    },
    end() {
      const out: Parsed[] = []
      if (finished) return out
      flush(out)
      if (lastError) out.push({ kind: 'error', message: lastError })
      return out
    }
  }
}

export const geminiAdapter: CliAdapter = {
  label: 'Gemini CLI',
  find: (workspace) => findCli('gemini', workspace),
  args: geminiArgs,
  env: geminiEnv,
  parser: () => geminiParser()
}

export class GeminiCliRun extends CliRun {
  constructor(deps: CliRunDeps) {
    super(geminiAdapter, deps)
  }
}

// ---- detection ----

/** Gemini CLI keeps its Google sign-in in this file; only whether it exists is looked at, never what is in it. */
export function geminiSignedIn(home: string = process.env['GEMINI_CLI_HOME'] ?? os.homedir(), exists: (p: string) => boolean = existsSync): boolean {
  return exists(path.join(home, '.gemini', 'oauth_creds.json'))
}

function version(bin: CliBinary): Promise<string | null> {
  const s = spawnSpec(bin, ['--version'])
  return new Promise((resolve) => {
    execFile(s.file, s.args, { env: geminiEnv(), timeout: 30_000, windowsHide: true }, (err, stdout) => resolve(err ? null : parseVersion(stdout)))
  })
}

export async function detectGemini(workspace: string | null): Promise<EngineStatus> {
  const base: EngineStatus = { engine: 'gemini', state: 'notFound', minVersion: GEMINI_MIN_VERSION }
  const bin = findCli('gemini', workspace)
  if (!bin) return base
  const v = await version(bin)
  if (!v) return { ...base, state: 'error' }
  if (!versionAtLeast(v, GEMINI_MIN_VERSION)) return { ...base, state: 'outdated', version: v }
  return { ...base, state: geminiSignedIn() ? 'ready' : 'signedOut', version: v }
}
