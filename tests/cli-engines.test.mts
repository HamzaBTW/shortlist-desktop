import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { effectiveEngine } from '../src/shared/api-key.ts'
import { activeEngine, isSignInEngine, RUN_ENGINES, type EngineSet, type RunEvent } from '../src/shared/engine.ts'
import { cleanSettings, DEFAULT_SETTINGS } from '../src/shared/ipc.ts'
import { CodexRun, codexArgs, codexParser } from '../src/main/engine/codex-cli.ts'
import { buildCliPrompt, claudePreferenceArgs, type CliOptions, type Parsed } from '../src/main/engine/cli-run.ts'
import { findCli, type CliBinary } from '../src/main/engine/find.ts'
import { AntigravityRun, acpArgs, acpPreference, isOwnScratch, pickOption, toPolicyCall } from '../src/main/engine/antigravity-acp.ts'
import { parseAntigravityModels } from '../src/main/engine/antigravity-cli.ts'
import { loginArgs } from '../src/main/engine/sign-in.ts'

const MOCK = fileURLToPath(new URL('./fixtures/mock-cli.mjs', import.meta.url))
const scratch = mkdtempSync(path.join(tmpdir(), 'shortlist-cli-'))
let n = 0
const fresh = (): string => {
  const d = path.join(scratch, `t${n++}`)
  mkdirSync(d, { recursive: true })
  return d
}
const opts: CliOptions = { acceptEdits: true, allowWeb: false, command: 'apply' }
const BYPASS = /yolo|dangerous|bypass|danger-full-access|skip-permissions/i

// ---- finding the program ----

test('findCli: a program inside the job-search folder is never picked, nor is a relative PATH entry', () => {
  const ws = 'C:\\Users\\me\\jobs'
  const real = 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd'
  const planted = `${ws}\\bin\\codex.exe`
  const env = { PATH: `${ws}\\bin;relative\\bin;C:\\Users\\me\\AppData\\Roaming\\npm`, APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }
  const isFile = (p: string): boolean => p === real || p === planted || p === 'relative\\bin\\codex.exe'
  assert.deepEqual(findCli('codex', ws, env, 'win32', isFile), { path: real, viaCmd: true })
  // Only the planted one exists: nothing is found.
  assert.equal(findCli('codex', ws, env, 'win32', (p) => p === planted), null)
  // Without a folder to keep out of, the PATH order wins (the detection of an installed program).
  assert.equal(findCli('codex', null, env, 'win32', (p) => p === planted)?.path, planted)
  // Antigravity: %LOCALAPPDATA%\\agy\\bin on Windows, ~/.local/bin and friends elsewhere; never inside the folder.
  const agyEnv = { PATH: `${ws}\\bin`, LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }
  assert.equal(findCli('agy', ws, agyEnv, 'win32', (p) => p === 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe')?.path, 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe')
  assert.equal(findCli('agy', ws, agyEnv, 'win32', (p) => p === `${ws}\\bin\\agy.exe`), null)
  assert.equal(findCli('agy', '/home/me/jobs', { PATH: '/home/me/jobs/bin:/usr/bin' }, 'linux', (p) => p === '/home/me/jobs/bin/agy'), null)
  assert.equal(findCli('agy', '/home/me/jobs', { PATH: '/home/me/jobs/bin:/usr/local/bin' }, 'linux', (p) => p === '/usr/local/bin/agy')?.path, '/usr/local/bin/agy')
})

// ---- the flags ----

test('CLI model and effort flags are optional, validated and present on Codex resume', () => {
  assert.deepEqual(claudePreferenceArgs({ model: 'opus', effort: 'max' }), ['--model', 'opus', '--effort', 'max'])
  assert.deepEqual(claudePreferenceArgs({ model: '--resume', effort: 'bad' }), [])
  const resume = '01a23f9d-05ba-7e30-ae23-0c37fcf8ce59'
  const preference = { model: 'gpt-5.4', effort: 'xhigh' } as const
  for (const session of [undefined, resume]) {
    const args = codexArgs({ ...opts, preference }, session)!
    const model = args.indexOf('--model')
    assert.ok(model > 0)
    assert.equal(args[model + 1], preference.model)
    assert.equal(args[args.indexOf('model_reasoning_effort=xhigh') - 1], '-c')
    assert.ok(args.includes('--ignore-user-config'))
  }
  const invalid = codexArgs({ ...opts, preference: { model: '-c', effort: 'max' } })!
  assert.ok(!invalid.includes('--model') && !invalid.some((arg) => arg.startsWith('model_reasoning_effort=')))
})

test('Antigravity model discovery groups CLI effort variants into ACP model IDs', () => {
  assert.deepEqual(parseAntigravityModels('Fetching models...\r\ngemini-4-neon-high\tGemini 4 Neon (High)\r\ngemini-4-neon-low\tGemini 4 Neon (Low)\r\norch-neon\tOrchestrator (Neon)\r\n'), [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' }, { id: 'orch-neon', label: 'Orchestrator (Neon)' }
  ])
})

test('ACP selects advertised model and effort values and skips defaults or unsupported choices', () => {
  const options = [
    { id: 'agent_model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ group: 'models', options: [{ value: 'gemini-4-carbon' }] }] },
    { id: 'effort', type: 'select', currentValue: 'medium', options: [{ value: 'high' }] }
  ]
  assert.deepEqual(acpPreference(options, { model: 'gemini-4-carbon-high' }, 'model'), { configId: 'agent_model', value: 'gemini-4-carbon' })
  assert.deepEqual(acpPreference(options, { model: 'gemini-4-carbon-high' }, 'effort'), { configId: 'effort', value: 'high' })
  assert.equal(acpPreference(options, { effort: 'xhigh' }, 'effort'), null)
  assert.equal(acpPreference(options, { model: 'gemini-4-neon' }, 'model'), null)
  assert.equal(acpPreference([], { effort: 'high' }, 'effort'), null)
})

test('codex flags: its own sandbox, never a bypass, and the prompt is not on the command line', () => {
  const first = codexArgs(opts)!
  assert.deepEqual(first.slice(0, 3), ['exec', '--sandbox', 'workspace-write'])
  assert.equal(first.at(-1), '-') // the prompt is read from stdin
  assert.ok(first.includes('--json') && first.includes('--ignore-user-config') && first.includes('approval_policy=never'))
  assert.ok(first.includes('sandbox_workspace_write.network_access=false'))
  assert.ok(codexArgs({ ...opts, allowWeb: true })!.includes('sandbox_workspace_write.network_access=true'))
  const id = '01a23f9d-05ba-7e30-ae23-0c37fcf8ce59'
  const again = codexArgs(opts, id)!
  assert.deepEqual(again.slice(0, 2), ['exec', 'resume'])
  assert.ok(again.includes('sandbox_mode=workspace-write')) // `exec resume` has no --sandbox flag
  assert.equal(again.at(-2), id)
  assert.equal(again.at(-1), '-')
  for (const a of [first, again]) assert.equal(a.some((x) => BYPASS.test(x)), false)
  assert.equal(codexArgs(opts, 'not-a-uuid; rm -rf /'), null)
  assert.equal(codexArgs(opts, '--last'), null)
  // Windows: --ignore-user-config drops Codex's Windows sandbox driver, so it is put back (both first turn and resume).
  for (const resume of [undefined, id]) {
    const win = codexArgs(opts, resume, 'win32')!
    assert.ok(win.includes('windows.sandbox=unelevated'))
    assert.equal(codexArgs(opts, resume, 'linux')!.some((x) => x.startsWith('windows.')), false)
    assert.equal(win.some((x) => BYPASS.test(x) || /danger/.test(x)), false)
  }
})

// ---- what each program says ----

const feed = (parser: { line(l: string): Parsed[] }, lines: object[]): Parsed[] => lines.flatMap((l) => parser.line(JSON.stringify(l)))

test('codex events -> session, tool, text, and a result (lines as codex-cli 0.173.0 printed them)', () => {
  const p = codexParser('PowerShell')
  const got = feed(p, [
    { type: 'thread.started', thread_id: '01a23f98-0d7d-7e12-98cd-479812baa93d' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'I’ll run the command.' } },
    { type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'x', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', status: 'completed' } },
    { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'ok' } },
    { type: 'turn.completed', usage: { input_tokens: 1 } }
  ])
  assert.deepEqual(got, [
    { kind: 'session', id: '01a23f98-0d7d-7e12-98cd-479812baa93d' },
    { kind: 'text', text: 'I’ll run the command.' },
    { kind: 'tool', tool: 'PowerShell' },
    { kind: 'text', text: 'ok' },
    { kind: 'done', result: 'ok', isError: false }
  ])
  assert.deepEqual(p.end(), [])
  assert.deepEqual(p.line('not json'), [])
  assert.deepEqual(feed(codexParser(), [{ type: 'item.completed', item: { type: 'file_change' } }, { type: 'item.started', item: { type: 'web_search' } }]), [{ kind: 'tool', tool: 'Write' }, { kind: 'tool', tool: 'WebSearch' }])
})

test('codex errors: a passing error is not a failure, a failed turn is, and a stream that just stops reports the last error', () => {
  const retry = codexParser()
  assert.deepEqual(feed(retry, [{ type: 'error', message: 'Reconnecting... 1/5' }, { type: 'turn.completed' }]), [{ kind: 'done', result: '', isError: false }])
  const failed = codexParser()
  assert.deepEqual(feed(failed, [{ type: 'error', message: 'rate limited' }, { type: 'turn.failed', error: { message: 'usage limit reached' } }]), [{ kind: 'error', message: 'usage limit reached' }])
  const cut = codexParser()
  feed(cut, [{ type: 'error', message: 'stream disconnected' }])
  assert.deepEqual(cut.end(), [{ kind: 'error', message: 'stream disconnected' }])
})

// ---- the prompt ----

function workspace(): string {
  const w = fresh()
  mkdirSync(path.join(w, '.claude', 'commands'), { recursive: true })
  writeFileSync(path.join(w, 'CLAUDE.md'), '# folder rules SECRET-RULES')
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'Apply to: $ARGUMENTS\nStop and ask.')
  return w
}

test("prompt: the folder's own CLAUDE.md and command text are loaded unchanged; a reply is only the reply", () => {
  const w = workspace()
  const first = buildCliPrompt('/apply https://jobs.example/1', w, 'Shortlist', false)
  assert.equal(first.command, 'apply')
  assert.match(first.text, /SECRET-RULES/)
  assert.match(first.text, /Apply to: https:\/\/jobs\.example\/1\nStop and ask\./)
  assert.match(first.text, /end your turn with that question/)
  assert.deepEqual(buildCliPrompt('Yes, proceed', w, 'Shortlist', true), { text: 'Yes, proceed', command: undefined })
  assert.match(buildCliPrompt('/rank', w, 'Shortlist', false).error ?? '', /no \.claude\/commands\/rank\.md|has no/)
  // A skill works as a command, as in the built-in engine.
  mkdirSync(path.join(w, '.claude', 'skills', 'upskill'), { recursive: true })
  writeFileSync(path.join(w, '.claude', 'skills', 'upskill', 'SKILL.md'), 'Compare postings.')
  assert.match(buildCliPrompt('/upskill', w, 'Shortlist', false).text, /Compare postings\./)
})

// ---- a real process (a stand-in program) ----

const mockBin: CliBinary = { path: process.execPath, viaCmd: false, prefix: [MOCK] }

function drive(Run: typeof CodexRun, w: string, over: Partial<ConstructorParameters<typeof CodexRun>[0]> = {}) {
  const events: RunEvent[] = []
  const run = new Run({ workspace: w, appName: 'Shortlist', options: opts, emit: (e) => events.push(e), find: () => mockBin, ...over })
  const until = async (pred: (e: RunEvent) => boolean): Promise<RunEvent> => {
    for (let i = 0; i < 600; i++) {
      const e = events.find(pred)
      if (e) return e
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`timed out; got ${JSON.stringify(events)}`)
  }
  const seen = (): { argv: string[]; stdin: string; pid: number; openaiKey: string | null; geminiKey: string | null } => JSON.parse(readFileSync(path.join(w, 'mock-cli-seen.json'), 'utf8'))
  return { run, events, until, seen }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('CodexRun: runs in the folder, the prompt arrives on stdin only, keys are scrubbed, events are normalised', async () => {
  process.env['OPENAI_API_KEY'] = 'sk-should-not-leak'
  try {
    const w = workspace()
    const d = drive(CodexRun, w)
    d.run.start('/apply https://jobs.example/1')
    const fin = (await d.until((e) => e.type === 'finished')) as Extract<RunEvent, { type: 'finished' }>
    assert.match(fin.result, /^got:/)
    assert.match(fin.sessionId ?? '', /^[0-9a-f-]{36}$/)
    assert.deepEqual(d.events.map((e) => e.type).filter((t, i, a) => a.indexOf(t) === i), ['started', 'session', 'tool', 'text', 'finished'])
    const seen = d.seen()
    assert.deepEqual(seen.argv.slice(0, 3), ['exec', '--sandbox', 'workspace-write'])
    assert.equal(seen.argv.some((a) => BYPASS.test(a)), false)
    assert.equal(seen.argv.some((a) => a.includes('jobs.example') || a.includes('SECRET-RULES')), false) // never on the command line
    assert.match(seen.stdin, /Apply to: https:\/\/jobs\.example\/1/)
    assert.match(seen.stdin, /SECRET-RULES/)
    assert.equal(seen.openaiKey, null)
    assert.equal(d.run.answer(), false)
  } finally {
    delete process.env['OPENAI_API_KEY']
  }
})

test('CodexRun: a reply resumes the same session with only the reply as the prompt', async () => {
  const w = workspace()
  const first = drive(CodexRun, w)
  first.run.start('/apply x')
  const fin = (await first.until((e) => e.type === 'finished')) as Extract<RunEvent, { type: 'finished' }>
  const second = drive(CodexRun, w)
  second.run.start('Yes, proceed', fin.sessionId!)
  await second.until((e) => e.type === 'finished')
  const seen = second.seen()
  assert.deepEqual(seen.argv.slice(0, 2), ['exec', 'resume'])
  assert.ok(seen.argv.includes(fin.sessionId!))
  assert.match(seen.stdin, /^Yes, proceed/)
  assert.doesNotMatch(seen.stdin, /SECRET-RULES/)
  const bad = drive(CodexRun, w)
  bad.run.start('hi', 'not-a-session')
  assert.match(((await bad.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /can no longer be continued/)
})

test('CodexRun: cancel ends the program and says so; a failed turn, a missing program and a missing command are plain failures', async () => {
  const w = workspace()
  const hang = drive(CodexRun, w)
  hang.run.start('/apply HANG')
  await hang.until((e) => e.type === 'session')
  await new Promise((r) => setTimeout(r, 200))
  const pid = hang.seen().pid
  assert.equal(alive(pid), true)
  assert.equal(hang.run.running, true)
  hang.run.cancel()
  assert.equal(((await hang.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, 'The run was stopped.')
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50))
  assert.equal(alive(pid), false)

  const failed = drive(CodexRun, w)
  failed.run.start('/apply FAIL')
  assert.equal(((await failed.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, 'usage limit reached')

  const missing = drive(CodexRun, w, { find: () => null })
  missing.run.start('/apply x')
  assert.match(((await missing.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /Codex CLI was not found/)

  const nocmd = drive(CodexRun, w)
  nocmd.run.start('/rank')
  assert.match(((await nocmd.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /can't run here/)
})

// ---- Antigravity CLI over ACP ----

const MOCK_ACP = fileURLToPath(new URL('./fixtures/mock-acp.mjs', import.meta.url))
const acpBin: CliBinary = { path: process.execPath, viaCmd: false, prefix: [MOCK_ACP] }

function driveAcp(w: string, over: Partial<ConstructorParameters<typeof AntigravityRun>[0]> = {}, optOver: Record<string, unknown> = {}) {
  const events: RunEvent[] = []
  const run = new AntigravityRun({
    workspace: w,
    appName: 'Shortlist',
    options: { acceptEdits: true, allowWeb: false, command: 'apply', autoApprove: false, shellAllow: ['python --version'], ...optOver },
    emit: (e) => {
      events.push(e)
      if (e.type === 'permission' && autoAnswer !== null) setTimeout(() => run.answer(e.ask.requestId, autoAnswer!), 20)
    },
    find: () => acpBin,
    ...over
  })
  let autoAnswer: boolean | null = null
  const until = async (pred: (e: RunEvent) => boolean): Promise<RunEvent> => {
    for (let i = 0; i < 600; i++) {
      const e = events.find(pred)
      if (e) return e
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error(`timed out; got ${JSON.stringify(events)}`)
  }
  const seen = (): { argv: string[]; pid: number; requests: string[]; configChanges: { sessionId: string; configId: string; value: string }[]; permissionAnswers: { outcome: string; optionId?: string }[]; cancelled: boolean; prompt?: string; allowedOutcome?: unknown; pushOutcome?: unknown; cardOutcome?: unknown; webOutcome?: unknown; unknownOutcome?: unknown; env: string | null } => JSON.parse(readFileSync(path.join(w, 'mock-acp-seen.json'), 'utf8'))
  return { run, events, until, seen, answerWith: (v: boolean) => (autoAnswer = v) }
}

function acpWorkspace(): string {
  const w = workspace()
  mkdirSync(path.join(w, 'tools'), { recursive: true })
  const settings = path.join(w, '.claude', 'settings.json')
  mkdirSync(path.dirname(settings), { recursive: true })
  writeFileSync(settings, JSON.stringify({ permissions: { allow: ['Bash(python --version)'] } }))
  return w
}

test('Antigravity applies updated options before prompting on new and resumed sessions, even if an option is refused', async () => {
  const resume = '01a23f9d-05ba-7e30-ae23-0c37fcf8ce59'
  for (const session of [undefined, resume]) {
    const { run, until, seen } = driveAcp(acpWorkspace(), {}, { preference: { model: 'test-model', effort: 'high' } })
    run.start('hello', session)
    const finished = await until((e) => e.type === 'finished' || e.type === 'failed')
    assert.equal(finished.type, 'finished')
    const sessionId = finished.type === 'finished' ? finished.sessionId : null
    assert.ok(sessionId)
    if (session) assert.equal(sessionId, session)
    assert.deepEqual(seen().requests.slice(0, 5), ['initialize', session ? 'session/load' : 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt'])
    assert.deepEqual(seen().configChanges, [
      { sessionId, configId: 'model', value: 'test-model' },
      { sessionId, configId: 'thought_level', value: 'high' }
    ])
  }
})
const cmd = (w: string, word: string): string => {
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), `Apply to: $ARGUMENTS ${word}\nStop and ask.`)
  return '/apply https://jobs.example/1'
}

test('antigravity ACP: the tool names become the policy\'s own, and the right option is answered', () => {
  const sh = process.platform === 'win32' ? 'PowerShell' : 'Bash'
  assert.deepEqual(toPolicyCall('run_command', { CommandLine: 'ls' }, undefined), { tool: sh, input: { command: 'ls' }, detail: 'ls', kind: 'command' })
  assert.deepEqual(toPolicyCall('write_file', { Path: '/w/a.txt' }, undefined), { tool: 'Write', input: { file_path: '/w/a.txt' }, detail: '/w/a.txt', kind: 'write' })
  assert.deepEqual(toPolicyCall('edit_file', { Path: '/w/e.txt' }, undefined), { tool: 'Write', input: { file_path: '/w/e.txt' }, detail: '/w/e.txt', kind: 'write' })
  assert.deepEqual(acpArgs('win32'), ['acp', '--stdio'])
  assert.deepEqual(acpArgs('linux'), ['acp', '--stdio', '--sandbox'])
  assert.equal(toPolicyCall('multi_replace_file_content', { TargetFile: '/w/b' }, undefined).input['file_path'], '/w/b')
  assert.equal(toPolicyCall('replace_file_content', {}, [{ path: '/w/c' }]).input['file_path'], '/w/c')
  assert.equal(toPolicyCall('read_url_content', { Url: 'https://x.example' }, undefined).tool, 'WebFetch')
  assert.equal(toPolicyCall('search_web', { Query: 'jobs' }, undefined).detail, 'jobs')
  assert.equal(toPolicyCall('browser_click_element', {}, undefined).kind, 'web')
  assert.equal(toPolicyCall('manage_task', { a: 1 }, undefined).kind, 'other')
  const options = [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'd', kind: 'reject_once' }, { optionId: 'x', kind: 'allow_always' }]
  assert.equal(pickOption(options, true), 'a')
  assert.equal(pickOption(options, false), 'd') // never allow_always
  assert.equal(pickOption([{ optionId: 'x', kind: 'allow_always' }], true), null)
  assert.equal(pickOption(undefined, true), null)
})

test('AntigravityRun (ACP): handshake, prompt only through the protocol, thoughts ignored, one result', async () => {
  const w = acpWorkspace()
  const d = driveAcp(w)
  d.run.start(cmd(w, 'PLAIN'))
  const fin = (await d.until((e) => e.type === 'finished')) as Extract<RunEvent, { type: 'finished' }>
  assert.equal(fin.result, 'All done.')
  assert.match(fin.sessionId ?? '', /^[0-9a-f-]{36}$/)
  assert.deepEqual(d.events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text), ['Let me look.', 'All done.'])
  assert.equal(JSON.stringify(d.events).includes('THINKING'), false)
  const seen = d.seen()
  assert.deepEqual(seen.argv, acpArgs())
  assert.equal(seen.argv.some((a) => BYPASS.test(a)), false)
  assert.equal(seen.argv.some((a) => a.includes('SECRET-RULES') || a.includes('jobs.example')), false)
  assert.deepEqual(seen.requests.slice(0, 3), ['initialize', 'session/new', 'session/prompt'])
  assert.equal(seen.requests.includes('session/set_mode'), false)
  assert.match(seen.prompt ?? '', /SECRET-RULES/)
  assert.equal(seen.env, null)
})

test('AntigravityRun (ACP): an allow-listed command goes ahead, a push is refused, others get a card and the answer is honoured', async () => {
  process.env['GEMINI_API_KEY'] = 'AIza-should-not-leak'
  try {
    const w = acpWorkspace()
    const d = driveAcp(w)
    d.answerWith(true)
    d.run.start(cmd(w, 'ALLOWED PUSH CARD'))
    await d.until((e) => e.type === 'finished')
    const cards = d.events.filter((e) => e.type === 'permission') as Extract<RunEvent, { type: 'permission' }>[]
    assert.equal(cards.length, 1) // only the python -c one; the allow-listed one and the push never asked
    assert.equal(cards[0]!.ask.kind, 'command')
    assert.match(cards[0]!.ask.detail, /python -c/)
    const denied = d.events.filter((e) => e.type === 'denied') as Extract<RunEvent, { type: 'denied' }>[]
    assert.deepEqual(denied.map((x) => [x.detail, x.reason]), [['git push origin main', 'gitPush']])
    const s = d.seen()
    assert.equal((s.allowedOutcome as { optionId: string }).optionId, 'allow')
    assert.equal((s.pushOutcome as { optionId: string }).optionId, 'deny')
    assert.equal((s.cardOutcome as { optionId: string }).optionId, 'allow')
    assert.equal(s.env, null) // a key in this app's environment never reaches the program
    // Deny on the card -> reject_once.
    const w2 = acpWorkspace()
    const d2 = driveAcp(w2)
    d2.answerWith(false)
    d2.run.start(cmd(w2, 'CARD'))
    await d2.until((e) => e.type === 'finished')
    assert.equal((d2.seen().cardOutcome as { optionId: string }).optionId, 'deny')
  } finally {
    delete process.env['GEMINI_API_KEY']
  }
})

test('AntigravityRun (ACP): web asks unless allowed, unknown tools ask, auto-approve lets those through', async () => {
  const w = acpWorkspace()
  const ask = driveAcp(w)
  ask.answerWith(true)
  ask.run.start(cmd(w, 'WEB UNKNOWN'))
  await ask.until((e) => e.type === 'finished')
  assert.deepEqual((ask.events.filter((e) => e.type === 'permission') as Extract<RunEvent, { type: 'permission' }>[]).map((e) => e.ask.kind), ['web', 'other'])
  const w2 = acpWorkspace()
  const open = driveAcp(w2, {}, { allowWeb: true, autoApprove: true })
  open.run.start(cmd(w2, 'WEB UNKNOWN CARD PUSH'))
  await open.until((e) => e.type === 'finished')
  assert.equal(open.events.some((e) => e.type === 'permission'), false) // nothing asked
  assert.equal(open.events.some((e) => e.type === 'denied' && (e as { reason: string }).reason === 'gitPush'), true) // but a push is still refused
})

test('AntigravityRun (ACP): a file write the rules would not allow stops the run (agy never asks before a write)', async () => {
  for (const [word, opt, reason] of [['WRITEOUT', {}, 'outsideFolder'], ['WRITEPROT', { autoApprove: true }, 'cannotAsk'], ['WRITEIN', { acceptEdits: false }, 'cannotAsk']] as const) {
    const w = acpWorkspace()
    const d = driveAcp(w, {}, opt)
    d.run.start(cmd(w, word))
    const f = (await d.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>
    assert.match(f.message, /Stopped: Antigravity CLI tried/, word)
    assert.equal((d.events.find((e) => e.type === 'denied') as { reason: string }).reason, reason, word)
    assert.equal(d.events.some((e) => e.type === 'finished'), false)
  }
  // edit_file with no announcement-as-running: the program asked first, so the answer decides and the run goes on.
  const wa = acpWorkspace()
  const asked = driveAcp(wa)
  asked.run.start(cmd(wa, 'ASKOUT'))
  await asked.until((e) => e.type === 'finished')
  assert.equal(asked.events.some((e) => e.type === 'denied' && (e as { reason: string }).reason === 'outsideFolder'), true)
  assert.equal(asked.events.some((e) => e.type === 'failed'), false)
  assert.equal(asked.seen().permissionAnswers[0]?.optionId, 'deny')
  // Announced as pending, then started without asking: that stops the run.
  const ws = acpWorkspace()
  const sneak = driveAcp(ws)
  sneak.run.start(cmd(ws, 'SNEAKOUT'))
  assert.match(((await sneak.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /Stopped: Antigravity CLI tried/)
  // A write inside the folder with "accept edits" on is fine.
  const w = acpWorkspace()
  const ok = driveAcp(w)
  ok.run.start(cmd(w, 'WRITEIN'))
  await ok.until((e) => e.type === 'finished')
  assert.equal(ok.events.some((e) => e.type === 'denied'), false)
})

test('the first CLI turn carries the named workspace agent and says to do its work directly', () => {
  const w = workspace()
  mkdirSync(path.join(w, '.claude', 'agents'), { recursive: true })
  writeFileSync(path.join(w, '.claude', 'agents', 'posting-scorer.md'), 'SCORER RULES')
  writeFileSync(path.join(w, '.claude', 'commands', 'rank.md'), 'Dispatch posting-scorer per job.')
  const t = buildCliPrompt('/rank', w, 'Shortlist', false).text
  assert.match(t, /--- Workspace agent: posting-scorer/)
  assert.match(t, /SCORER RULES/)
  assert.match(t, /do that agent's work directly/)
})

test("isOwnScratch: only agy's own scratch folder for this session", () => {
  const home = path.resolve('/home/u')
  const sid = '11111111-2222-3333-4444-555555555555'
  const other = '66666666-2222-3333-4444-555555555555'
  const root = path.join(home, '.gemini', 'antigravity-cli', 'brain', sid)
  assert.equal(isOwnScratch(path.join(root, 'scratch', 'inspect_raw.py'), sid, home), true)
  assert.equal(isOwnScratch(path.join(root, 'scratch', 'sub', 'a.py'), sid, home), true)
  assert.equal(isOwnScratch(path.join(root, 'scratch', 'x.py'), other, home), false)
  assert.equal(isOwnScratch(path.join(root, 'scratch', '..', '..', 'x.py'), sid, home), false)
  assert.equal(isOwnScratch(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), sid, home), false)
  assert.equal(isOwnScratch(path.join(root, '.system_generated', 'x'), sid, home), false)
  assert.equal(isOwnScratch(root + path.sep + 'scratch', sid, home), false)
  assert.equal(isOwnScratch('scratch/x.py', sid, home), false)
  assert.equal(isOwnScratch(path.join(root, 'scratch', 'x.py'), null, home), false)
  assert.equal(isOwnScratch(path.join(root, 'scratch', 'x.py'), 'not-a-session', home), false)
  assert.equal(isOwnScratch('', sid, home), false)
})

test("AntigravityRun (ACP): agy's own scratch folder is allowed, another session's is not", async () => {
  const w = acpWorkspace()
  const ok = driveAcp(w, {}, { acceptEdits: false })
  ok.run.start(cmd(w, 'OWNSCRATCH'))
  await ok.until((e) => e.type === 'finished')
  assert.equal(ok.events.some((e) => e.type === 'denied' || e.type === 'failed'), false)
  const w2 = acpWorkspace()
  const bad = driveAcp(w2)
  bad.run.start(cmd(w2, 'OTHERSESS'))
  assert.match(((await bad.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /Stopped: Antigravity CLI tried/)
})

test('AntigravityRun (ACP): a reply loads the same session and the replayed history is not this turn', async () => {
  const w = acpWorkspace()
  const first = driveAcp(w)
  first.run.start(cmd(w, 'PLAIN'))
  const fin = (await first.until((e) => e.type === 'finished')) as Extract<RunEvent, { type: 'finished' }>
  const again = driveAcp(w)
  again.run.start('Yes, proceed', fin.sessionId!)
  const f2 = (await again.until((e) => e.type === 'finished')) as Extract<RunEvent, { type: 'finished' }>
  assert.equal(f2.sessionId, fin.sessionId)
  assert.equal(JSON.stringify(again.events).includes('OLD ANSWER'), false)
  assert.deepEqual(again.seen().requests.slice(0, 3), ['initialize', 'session/load', 'session/prompt'])
  assert.equal(again.seen().prompt, 'Yes, proceed')
  const bad = driveAcp(w)
  bad.run.start('hi', 'not-a-session')
  assert.match(((await bad.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /can no longer be continued/)
  const none = driveAcp(w, { find: () => null })
  none.run.start(cmd(w, 'PLAIN'))
  assert.match(((await none.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /Antigravity CLI was not found/)
})

test('AntigravityRun (ACP): cancel tells agy, ends the process, closes waiting cards and says so', async () => {
  const w = acpWorkspace()
  const d = driveAcp(w)
  d.run.start(cmd(w, 'CARD')) // no auto answer: the card stays open
  await d.until((e) => e.type === 'permission')
  const pid = d.seen().pid
  assert.equal(alive(pid), true)
  d.run.cancel()
  assert.equal(((await d.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, 'The run was stopped.')
  assert.equal(d.events.some((e) => e.type === 'permissionClosed'), true)
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50))
  assert.equal(alive(pid), false)
  assert.equal(d.run.answer('nope', true), false)
})

// ---- settings and sign-in ----

test('all four engines: settings accept them, the active one is picked, only a known program can be signed in to', () => {
  assert.deepEqual([...RUN_ENGINES], ['claude-code', 'api-key', 'codex', 'antigravity'])
  for (const e of RUN_ENGINES) assert.equal(cleanSettings({ engine: e }).engine, e)
  assert.equal(cleanSettings({ engine: 'codex-ish' }, { ...DEFAULT_SETTINGS, engine: 'antigravity' }).engine, 'antigravity') // junk keeps the old value
  // An old saved "gemini" engine (the Gemini CLI engine was replaced) is ignored, not trusted.
  assert.equal(cleanSettings({ engine: 'gemini' }).engine, DEFAULT_SETTINGS.engine)
  assert.equal(cleanSettings({ engine: 42 }).engine, DEFAULT_SETTINGS.engine)
  const set: EngineSet = {
    active: 'codex',
    claudeCode: { engine: 'claude-code', state: 'ready' },
    apiKey: { engine: 'api-key', state: 'noKey' },
    codex: { engine: 'codex', state: 'signedOut' },
    antigravity: { engine: 'antigravity', state: 'outdated' }
  }
  assert.equal(activeEngine(set).engine, 'codex')
  assert.equal(activeEngine({ ...set, active: 'antigravity' }).state, 'outdated')
  assert.equal(activeEngine({ ...set, active: 'api-key' }).state, 'noKey')
  assert.equal(activeEngine({ ...set, active: 'claude-code' }).state, 'ready')
  for (const ok of ['claude-code', 'codex', 'antigravity']) assert.equal(isSignInEngine(ok), true)
  for (const bad of ['api-key', 'powershell', '', 'codex --yolo', null, 7, undefined]) assert.equal(isSignInEngine(bad), false)
  assert.deepEqual([loginArgs('claude-code'), loginArgs('codex'), loginArgs('antigravity')], [['auth', 'login'], ['login'], []])
  assert.equal(effectiveEngine('codex'), 'codex')
})
