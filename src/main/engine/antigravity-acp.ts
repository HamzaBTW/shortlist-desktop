import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { cleanCliPreference, type PermissionAsk, type RunEvent } from '../../shared/engine.ts'
import { antigravityEnv, antigravityModelVariant } from './antigravity-cli.ts'
import { buildCliPrompt, spawnSpec, type CliOptions } from './cli-run.ts'
import type { CliBinary } from './find.ts'
import { findCli } from './find.ts'
import { resolveSafe } from './fs-safe.ts'
import { judgeBuiltin, type BuiltinOptions, type Verdict } from './policy.ts'
import { killTree } from './proc.ts'
import type { RunHandle } from './run-handle.ts'

// Engine "Antigravity CLI", run through `agy acp --stdio` (the Agent Client Protocol: JSON-RPC 2.0
// over stdin/stdout). Its print mode refuses every shell command because it can't ask; this
// mode asks, so Shortlist's own rules and approval cards decide. Checked live on agy 1.5.23/1.5.24.
//
// What agy does and does not ask (seen live):
//  - shell commands (run_command) and web tools: `session/request_permission` before they run.
//  - file writes (write_file ...): NOT asked, in any mode, with or without --sandbox: a write
//    inside the folder and one outside it both just happen. So a file write can only be noticed
//    when its `tool_call` is announced, and then the run is stopped at once. That is best effort:
//    a write that is announced and finishes in the same moment can't be taken back.
//  - reads (view_file, grep_search ...): not asked either.
// Never --dangerously-skip-permissions. No `session/set_mode` (it only makes edits quieter).

export interface AcpOptions extends CliOptions {
  autoApprove?: boolean
  /** Shell commands the folder's own .claude/settings.json allows (see readShellAllowList). */
  shellAllow?: string[]
}

export interface AcpDeps {
  workspace: string
  appName: string
  options: AcpOptions
  emit: (event: RunEvent) => void
  /** Test hook: a different way to find the program. */
  find?: (workspace: string) => CliBinary | null
}

type Json = Record<string, unknown>
const rec = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const shellName = (): string => (process.platform === 'win32' ? 'PowerShell' : 'Bash')

function configChoice(options: unknown, key: 'model' | 'effort') {
  const category = key === 'model' ? 'model' : 'thought_level'
  return (Array.isArray(options) ? options.map(rec) : []).find((option) =>
    option['type'] === 'select' && Boolean(str(option['id'])) &&
    (option['category'] === category || option['id'] === key || option['id'] === category))
}

function supportsValue(option: Json, value: string): boolean {
  const choices: unknown = option['options']
  return Array.isArray(choices) && choices.some((entry) => {
    const choice = rec(entry)
    return choice['value'] === value || (Array.isArray(choice['options']) && choice['options'].some((item) => rec(item)['value'] === value))
  })
}

/** Choose advertised values, including grouped options and agy's combined CLI model names. */
export function acpPreference(options: unknown, input: unknown, key: 'model' | 'effort'): { configId: string; value: string } | null {
  const option = configChoice(options, key)
  if (!option) return null
  const preference = cleanCliPreference('antigravity', input)
  const variant = preference.model ? antigravityModelVariant(preference.model) : undefined
  const modelOption = key === 'model' ? option : configChoice(options, 'model')
  const standalone = preference.model && modelOption && supportsValue(modelOption, preference.model)
  const value = key === 'model' ? (standalone ? preference.model : variant?.model) : (preference.effort ?? (standalone ? undefined : variant?.effort))
  return value && value !== option['currentValue'] && supportsValue(option, value) ? { configId: str(option['id']), value } : null
}

const FILE_TOOLS = new Set(['write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit', 'delete_knowledge'])
const WEB_TOOLS = new Set(['read_url_content', 'search_web', 'open_browser_url', 'execute_browser_javascript', 'browser_subagent', 'read_browser_page', 'click_browser_pixel'])

/** agy's tool (name + arguments) in the policy's own terms. */
export function toPolicyCall(name: string, input: Json, locations: unknown): { tool: string; input: Json; detail: string; kind: PermissionAsk['kind'] } {
  if (name === 'run_command') {
    const command = str(input['CommandLine'])
    return { tool: shellName(), input: { command }, detail: command, kind: 'command' }
  }
  if (FILE_TOOLS.has(name)) {
    const loc = Array.isArray(locations) ? str(rec(locations[0])['path']) : ''
    const file = str(input['Path']) || str(input['TargetFile']) || str(input['AbsolutePath']) || loc
    return { tool: 'Write', input: { file_path: file }, detail: file, kind: 'write' }
  }
  if (WEB_TOOLS.has(name) || name.startsWith('browser_')) {
    const target = str(input['Url']) || str(input['URL']) || str(input['Query']) || name
    return { tool: 'WebFetch', input: { url: target }, detail: target, kind: 'web' }
  }
  let args = ''
  try {
    args = JSON.stringify(input)
  } catch {
    args = ''
  }
  return { tool: name, input, detail: `${name}${args && args !== '{}' ? ` ${args.slice(0, 300)}` : ''}`, kind: 'other' }
}

/**
 * agy keeps one-off scripts in its own per-conversation scratch folder (~/.gemini/antigravity-cli/brain/<id>/scratch).
 * That is the program's own temp space, not the person's files. Only that exact folder, for this
 * session's id: `..`, links and other sessions' folders fail resolveSafe.
 */
export function isOwnScratch(file: string, sessionId: string | null, home: string = os.homedir()): boolean {
  if (!sessionId || !SESSION.test(sessionId) || !file || !path.isAbsolute(file)) return false
  const root = path.resolve(home, '.gemini', 'antigravity-cli', 'brain', sessionId, 'scratch')
  const r = resolveSafe(root, file)
  return r.ok && r.rel !== '' && r.rel !== '.'
}

/** The program's flags: its own sandbox is used off Windows only (on Windows it breaks every shell command). */
export function acpArgs(platform: string = process.platform): string[] {
  return platform === 'win32' ? ['acp', '--stdio'] : ['acp', '--stdio', '--sandbox']
}

/** The one option to answer with: the allow_once / reject_once the program offered. */
export function pickOption(options: unknown, allow: boolean): string | null {
  const list = Array.isArray(options) ? options.map(rec) : []
  const want = allow ? 'allow_once' : 'reject_once'
  return str(list.find((o) => o['kind'] === want)?.['optionId']) || null
}

export class AntigravityRun implements RunHandle {
  readonly runId = randomUUID()
  private child: ChildProcess | null = null
  private ended = false
  private cancelled = false
  private nextId = 0
  private sessionId: string | null = null
  private muted = false
  private segment = ''
  private last = ''
  private readonly seenCalls = new Set<string>()
  /** Announced writes the program has not asked about (yet): if one starts running unasked, the run stops. */
  private readonly unasked = new Map<string, { tool: string; input: Json; detail: string }>()
  private readonly calls = new Map<number | string, (m: Json) => void>()
  private readonly waiting = new Map<string, (allow: boolean) => void>()
  private grace: ReturnType<typeof setTimeout> | null = null
  private readonly d: AcpDeps

  constructor(deps: AcpDeps) {
    this.d = deps
  }

  get running(): boolean {
    return this.child !== null && !this.ended
  }

  start(prompt: string, resumeSessionId?: string): void {
    const bin = (this.d.find ?? ((w: string) => findCli('agy', w)))(this.d.workspace)
    if (!bin) return this.fail('Antigravity CLI was not found on this computer.')
    if (resumeSessionId !== undefined && !SESSION.test(resumeSessionId)) return this.fail('That session can no longer be continued.')
    const built = buildCliPrompt(prompt, this.d.workspace, this.d.appName, resumeSessionId !== undefined)
    if (built.error) return this.fail(built.error)

    const spec = spawnSpec(bin, acpArgs())
    const child = spawn(spec.file, spec.args, { cwd: this.d.workspace, env: antigravityEnv(), windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    this.d.emit({ type: 'started', runId: this.runId })
    readline.createInterface({ input: child.stdout! }).on('line', (line) => this.onLine(line))
    let stderr = ''
    child.stderr!.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-2000)
    })
    child.stdin!.on('error', () => undefined)
    child.on('error', () => this.fail('Antigravity CLI could not be started.'))
    child.on('close', (code) => {
      this.child = null
      for (const resolve of this.calls.values()) resolve({ error: true })
      this.calls.clear()
      this.closeWaiting()
      if (this.ended) return
      if (this.cancelled) return this.fail('The run was stopped.')
      this.fail(`Antigravity CLI stopped (exit ${code}). ${stderr.trim().split('\n').pop() ?? ''}`.trim())
    })
    void this.converse(built.text, resumeSessionId)
  }

  answer(requestId: string, allow: boolean): boolean {
    const w = this.waiting.get(requestId)
    if (!w) return false
    this.waiting.delete(requestId)
    w(allow)
    this.d.emit({ type: 'permissionClosed', runId: this.runId, requestId })
    return true
  }

  answerQuestion(): boolean {
    return false
  }

  cancel(): void {
    this.cancelled = true
    if (this.sessionId) this.notify('session/cancel', { sessionId: this.sessionId })
    this.closeWaiting()
    if (this.child) killTree(this.child)
  }

  // ---- the conversation ----

  private async converse(text: string, resume?: string): Promise<void> {
    try {
      const init = await this.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
      if (init['error']) return this.fail('Antigravity CLI did not start a session.')
      let sessionId: string
      let session: Json
      if (resume) {
        // The program replays the old conversation before it answers: that replay is not this turn.
        this.muted = true
        const r = await this.request('session/load', { sessionId: resume, cwd: this.d.workspace, mcpServers: [] })
        this.muted = false
        if (r['error']) return this.fail('That session can no longer be continued.')
        sessionId = resume
        session = rec(r['result'])
      } else {
        const r = await this.request('session/new', { cwd: this.d.workspace, mcpServers: [] })
        session = rec(r['result'])
        sessionId = str(session['sessionId'])
        if (!SESSION.test(sessionId)) return this.fail(str(rec(r['error'])['message']) || 'Antigravity CLI did not start a session.')
      }
      this.sessionId = sessionId
      this.d.emit({ type: 'session', runId: this.runId, sessionId })
      let config = session['configOptions']
      for (const key of ['model', 'effort'] as const) {
        if (this.cancelled || this.ended || !this.child) return
        const change = acpPreference(config, this.d.options.preference, key)
        if (!change) continue
        const response = await this.request('session/set_config_option', { sessionId, ...change }, 3000)
        const updated = rec(response['result'])['configOptions']
        if (Array.isArray(updated)) config = updated
      }
      if (this.cancelled || this.ended || !this.child) return
      const res = await this.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
      if (this.ended) return
      if (this.cancelled) return this.fail('The run was stopped.')
      this.flush()
      const stop = str(rec(res['result'])['stopReason'])
      if (res['error']) return this.fail(str(rec(res['error'])['message']).slice(0, 300) || 'Antigravity CLI could not finish this turn.')
      if (stop === 'cancelled') return this.fail('The run was stopped.')
      if (stop === 'end_turn' || stop === 'max_turn_requests') {
        this.ended = true
        this.d.emit({ type: 'finished', runId: this.runId, sessionId, result: this.last, isError: false })
        this.finishUp()
      } else this.fail(`Antigravity CLI stopped this turn (${stop || 'no reason given'}).`)
    } catch {
      this.fail('Antigravity CLI could not finish this turn.')
    }
  }

  /** One turn per process: it is given a moment to save its session, then ended. */
  private finishUp(): void {
    const child = this.child
    if (!child) return
    child.stdin?.end()
    this.grace = setTimeout(() => killTree(child), 1500)
    child.once('close', () => {
      if (this.grace) clearTimeout(this.grace)
    })
  }

  // ---- JSON-RPC plumbing ----

  private write(o: Json): void {
    if (this.child?.stdin?.writable) this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`)
  }

  private request(method: string, params: Json, timeout?: number): Promise<Json> {
    return new Promise((resolve) => {
      const id = ++this.nextId
      const timer = timeout === undefined ? undefined : setTimeout(() => {
        this.calls.delete(id)
        resolve({ error: true })
      }, timeout)
      this.calls.set(id, (response) => {
        clearTimeout(timer)
        resolve(response)
      })
      this.write({ id, method, params })
    })
  }

  private notify(method: string, params: Json): void {
    this.write({ method, params })
  }

  private onLine(line: string): void {
    let m: Json
    try {
      m = JSON.parse(line) as Json
    } catch {
      return
    }
    const method = str(m['method'])
    if (!method) {
      const done = this.calls.get(m['id'] as number)
      if (done) {
        this.calls.delete(m['id'] as number)
        done(m)
      }
      return
    }
    const params = rec(m['params'])
    if (method === 'session/update') return this.onUpdate(rec(params['update']))
    if (method === 'session/request_permission' && m['id'] !== undefined) return void this.onPermission(m['id'] as number | string, params)
    // Anything else the program asks of the client (files, a terminal) is not offered.
    if (m['id'] !== undefined) this.write({ id: m['id'], error: { code: -32601, message: 'Not supported' } })
  }

  private onUpdate(u: Json): void {
    if (this.muted || this.ended) return
    switch (u['sessionUpdate']) {
      case 'agent_message_chunk':
        this.segment += str(rec(u['content'])['text'])
        break
      case 'tool_call': {
        const id = str(u['toolCallId'])
        if (id && this.seenCalls.has(id)) return
        this.seenCalls.add(id)
        this.flush()
        const call = toPolicyCall(str(u['name']), rec(u['rawInput'] ?? u['args']), u['locations'])
        this.d.emit({ type: 'tool', runId: this.runId, tool: call.tool })
        if (call.kind === 'write') {
          // Announced as pending: the program may still ask, and then the answer decides.
          if (str(u['status']) === 'pending') this.unasked.set(id, call)
          else this.checkWrite(call)
        }
        break
      }
      case 'tool_call_update': {
        const id = str(u['toolCallId'])
        const call = this.unasked.get(id)
        const st = str(u['status'])
        if (call && (st === 'in_progress' || st === 'completed')) {
          this.unasked.delete(id)
          this.checkWrite(call)
        }
        break
      }
      // agent_thought_chunk, usage_update, plans, mode and title updates: not shown.
    }
  }

  private flush(): void {
    const t = this.segment.trim()
    this.segment = ''
    if (!t) return
    this.last = t
    this.d.emit({ type: 'text', runId: this.runId, text: t })
  }

  private policy(): BuiltinOptions {
    const o = this.d.options
    return { acceptEdits: o.acceptEdits, allowWeb: o.allowWeb, autoApprove: o.autoApprove ?? false, command: o.command, shellAllow: o.shellAllow ?? [] }
  }

  /** agy does not ask before a file write, so one that the rules would not allow stops the run. */
  private checkWrite(call: { tool: string; input: Json; detail: string }): void {
    if (isOwnScratch(call.detail, this.sessionId)) return
    const v = judgeBuiltin(call.tool, call.input, this.d.workspace, this.policy())
    if (v.decision === 'allow') return
    this.d.emit({ type: 'denied', runId: this.runId, detail: call.detail, reason: v.decision === 'deny' ? v.reason : 'cannotAsk' })
    this.fail(v.decision === 'deny' ? `Stopped: Antigravity CLI tried to write outside your folder (${call.detail}). It may already have been written: check that file.` : `Stopped: Antigravity CLI tried to change ${call.detail}, which needs your permission, and this engine can't ask before a file change.`)
    if (this.sessionId) this.notify('session/cancel', { sessionId: this.sessionId })
    if (this.child) killTree(this.child)
  }

  private async onPermission(rpcId: number | string, params: Json): Promise<void> {
    const tc = rec(params['toolCall'])
    this.unasked.delete(str(tc['toolCallId']))
    const call = toPolicyCall(str(tc['name']), rec(tc['rawInput'] ?? tc['args']), tc['locations'])
    let verdict: Verdict = call.kind === 'write' && isOwnScratch(call.detail, this.sessionId) ? { decision: 'allow' } : judgeBuiltin(call.tool, call.input, this.d.workspace, this.policy())
    // A tool this app has no rule for asks the person (or goes ahead under auto-approve).
    if (verdict.decision === 'deny' && verdict.reason === 'unknownTool') verdict = this.d.options.autoApprove ? { decision: 'allow' } : { decision: 'ask' }
    let allow: boolean
    if (verdict.decision === 'deny') {
      this.d.emit({ type: 'denied', runId: this.runId, detail: call.detail, reason: verdict.reason })
      allow = false
    } else if (verdict.decision === 'ask') {
      allow = await new Promise<boolean>((resolve) => {
        const requestId = randomUUID()
        this.waiting.set(requestId, resolve)
        const detail = verdict.decision === 'ask' && verdict.protectedPath ? `${call.detail} (part of the framework's own commands or tools)` : call.detail
        this.d.emit({ type: 'permission', runId: this.runId, ask: { requestId, tool: call.tool, detail, kind: call.kind } })
      })
    } else allow = true
    const optionId = pickOption(params['options'], allow)
    if (this.cancelled || this.ended || !optionId) return void this.write({ id: rpcId, result: { outcome: { outcome: 'cancelled' } } })
    this.write({ id: rpcId, result: { outcome: { outcome: 'selected', optionId } } })
  }

  /** Cards still waiting when the run ends are closed (their answer is "no"). */
  private closeWaiting(): void {
    for (const [requestId, resolve] of [...this.waiting]) {
      this.waiting.delete(requestId)
      resolve(false)
      this.d.emit({ type: 'permissionClosed', runId: this.runId, requestId })
    }
  }

  private fail(message: string): void {
    if (this.ended) return
    this.ended = true
    this.d.emit({ type: 'failed', runId: this.runId, message })
  }
}
