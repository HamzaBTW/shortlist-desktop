import { execFile } from 'node:child_process'
import { cleanCliPreference, type EngineStatus } from '../../shared/engine.ts'
import { CliRun, spawnSpec, type CliAdapter, type CliOptions, type CliRunDeps, type LineParser, type Parsed } from './cli-run.ts'
import { findCli, parseVersion, versionAtLeast, type CliBinary } from './find.ts'
import { scrubbedEnv } from './tools.ts'

// Engine "Codex CLI": the person's own installed `codex`, signed in with their ChatGPT plan (or
// whatever `codex login` set up). Flags checked against codex-cli 0.173.0 (`codex exec --help`,
// 2026-12-04); that is also the lowest version accepted, because the flags below
// (--ignore-user-config, exec resume with --json) are not known to exist earlier.

export const CODEX_MIN_VERSION = '0.173.0'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The environment Codex gets: the person's own minus credential-looking variables (its login is a file in CODEX_HOME). */
export const codexEnv = (): NodeJS.ProcessEnv => scrubbedEnv()

/**
 * The flags for one turn. Never a bypass: no --dangerously-bypass-approvals-and-sandbox, no
 * danger-full-access, no --yolo. The prompt is not here; it goes in through stdin ("-").
 *  - exec --json: events as JSON lines
 *  - --sandbox workspace-write: Codex's own sandbox lets it write only inside the folder
 *  - approval_policy=never: it never waits for a question this app could not answer
 *  - --ignore-user-config: the person's ~/.codex/config.toml (profiles, MCP servers, a looser
 *    sandbox) does not apply; the login still does
 *  - network off in the sandbox unless the person let web lookups go ahead
 *  - Windows: --ignore-user-config also drops Codex's Windows sandbox driver, and then every
 *    command is refused as blocked by policy. `windows.sandbox=unelevated` puts it back (no
 *    administrator prompt); it is still Codex's own sandbox, writes only inside the folder.
 */
export function codexArgs(opts: CliOptions, resume?: string, platform: string = process.platform): string[] | null {
  if (resume !== undefined && !UUID.test(resume)) return null
  const common = ['--json', '--skip-git-repo-check', '--ignore-user-config', '-c', 'approval_policy=never', '-c', `sandbox_workspace_write.network_access=${opts.allowWeb ? 'true' : 'false'}`, ...(platform === 'win32' ? ['-c', 'windows.sandbox=unelevated'] : [])]
  const { model, effort } = cleanCliPreference('codex', opts.preference)
  if (model) common.push('--model', model)
  if (effort) common.push('-c', `model_reasoning_effort=${effort}`)
  if (resume === undefined) return ['exec', '--sandbox', 'workspace-write', ...common, '-']
  // `exec resume` has no --sandbox flag; the same setting goes in as a config value.
  return ['exec', 'resume', ...common, '-c', 'sandbox_mode=workspace-write', resume, '-']
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Codex's JSON lines (`codex exec --json`) -> this app's events. */
export function codexParser(shell = process.platform === 'win32' ? 'PowerShell' : 'Bash'): LineParser {
  let last = ''
  let lastError = ''
  let finished = false
  return {
    line(raw) {
      let m: Record<string, unknown>
      try {
        m = JSON.parse(raw) as Record<string, unknown>
      } catch {
        return []
      }
      const out: Parsed[] = []
      switch (m['type']) {
        case 'thread.started':
          if (UUID.test(asString(m['thread_id']))) out.push({ kind: 'session', id: asString(m['thread_id']) })
          break
        case 'item.started': {
          const item = (m['item'] ?? {}) as Record<string, unknown>
          // A tool is reported when it starts, so progress shows while it runs.
          if (item['type'] === 'command_execution') out.push({ kind: 'tool', tool: shell })
          else if (item['type'] === 'web_search') out.push({ kind: 'tool', tool: 'WebSearch' })
          else if (item['type'] === 'mcp_tool_call') out.push({ kind: 'tool', tool: `${asString(item['server'])}.${asString(item['tool'])}`.slice(0, 80) })
          break
        }
        case 'item.completed': {
          const item = (m['item'] ?? {}) as Record<string, unknown>
          if (item['type'] === 'agent_message' && asString(item['text'])) {
            last = asString(item['text'])
            out.push({ kind: 'text', text: last })
          } else if (item['type'] === 'file_change') out.push({ kind: 'tool', tool: 'Write' })
          break
        }
        case 'turn.completed':
          finished = true
          out.push({ kind: 'done', result: last, isError: false })
          break
        case 'turn.failed': {
          const e = (m['error'] ?? {}) as Record<string, unknown>
          finished = true
          out.push({ kind: 'error', message: asString(e['message']) || lastError || 'Codex could not finish this turn.' })
          break
        }
        case 'error':
          // May be a passing problem (a retry); the turn's own end says whether it failed.
          lastError = asString(m['message']).slice(0, 300)
          break
      }
      return out
    },
    end() {
      return finished ? [] : lastError ? [{ kind: 'error', message: lastError }] : []
    }
  }
}

export const codexAdapter: CliAdapter = {
  label: 'Codex CLI',
  find: (workspace) => findCli('codex', workspace),
  args: codexArgs,
  env: codexEnv,
  parser: () => codexParser()
}

export class CodexRun extends CliRun {
  constructor(deps: CliRunDeps) {
    super(codexAdapter, deps)
  }
}

// ---- detection and sign-in ----

function runProgram(bin: CliBinary, args: string[]): Promise<{ ok: boolean; out: string }> {
  const s = spawnSpec(bin, args)
  return new Promise((resolve) => {
    execFile(s.file, s.args, { env: codexEnv(), timeout: 20_000, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}` }))
  })
}

/** Installed, recent enough, signed in? Only the yes/no of the sign-in is kept (the output names the account). */
export async function detectCodex(workspace: string | null): Promise<EngineStatus> {
  const base: EngineStatus = { engine: 'codex', state: 'notFound', minVersion: CODEX_MIN_VERSION }
  const bin = findCli('codex', workspace)
  if (!bin) return base
  const v = await runProgram(bin, ['--version'])
  const version = v.ok ? parseVersion(v.out) : null
  if (!version) return { ...base, state: 'error' }
  if (!versionAtLeast(version, CODEX_MIN_VERSION)) return { ...base, state: 'outdated', version }
  // `codex login status` exits 0 when signed in, non-zero when not.
  const s = await runProgram(bin, ['login', 'status'])
  return { ...base, state: s.ok ? 'ready' : 'signedOut', version }
}
