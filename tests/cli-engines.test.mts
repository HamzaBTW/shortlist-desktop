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
import { buildCliPrompt, type CliOptions, type Parsed } from '../src/main/engine/cli-run.ts'
import { findCli, type CliBinary } from '../src/main/engine/find.ts'
import { AntigravityRun, antigravityArgs, antigravityInput, antigravityParser } from '../src/main/engine/antigravity-cli.ts'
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
})

test('antigravity flags: never skip-permissions; sandbox always; edits only when "accept edits" is on; the prompt is not here', () => {
  const id = '88975f48-4174-49d2-b052-f47f37e7798b'
  const on = antigravityArgs(opts)!
  assert.deepEqual(on, ['--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', '--mode', 'accept-edits', '-p='])
  const off = antigravityArgs({ ...opts, acceptEdits: false })!
  assert.equal(off.includes('--mode'), false)
  assert.deepEqual(antigravityArgs(opts, id)!.slice(-3), ['--conversation', id, '-p='])
  for (const a of [on, off, antigravityArgs(opts, id)!]) {
    assert.equal(a.some((x: string) => BYPASS.test(x)), false)
    assert.equal(a.includes('--sandbox'), true)
    assert.equal(a.every((x: string) => !/\s/.test(x)), true)
  }
  assert.equal(antigravityArgs(opts, 'latest'), null) // only a real conversation id
  assert.equal(antigravityArgs(opts, '--continue'), null)
  // The prompt is one JSON line, quotes and newlines escaped.
  assert.deepEqual(JSON.parse(antigravityInput('say "hi"\nthen stop')), { event: 'user', message: { content: 'say "hi"\nthen stop' } })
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

test('antigravity events -> session once, one paragraph per response step, tool, and a result (shapes seen on agy 1.5.23)', () => {
  const id = '88975f48-4174-49d2-b052-f47f37e7798b'
  const su = (u: Record<string, unknown>) => ({ event: 'step_update', step_update: { conversation_id: id, ...u } })
  const p = antigravityParser()
  const got = feed(p, [
    { event: 'init', conversation_id: id, init: { cwd: 'x', tools: [], permission_mode: 'request-review' } },
    su({ step_index: 0, state: 'DONE', step_type: 'user_input' }),
    su({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Let me ' }),
    su({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'look.\n' }),
    su({ step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'ls' } } }),
    su({ step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'run_command' }),
    su({ step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'All done.' }),
    su({ step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '\n' }),
    { event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: 'All done.\n', num_turns: 1 } }
  ])
  assert.deepEqual(got, [
    { kind: 'session', id },
    { kind: 'text', text: 'Let me look.' },
    { kind: 'tool', tool: 'run_command' },
    { kind: 'text', text: 'All done.' },
    { kind: 'done', result: 'All done.', isError: false }
  ])
  // A turn that was only denied a command or file change says so in plain words, as a failure.
  const denied = feed(antigravityParser(), [{ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'command' }] } }])
  assert.equal(denied[0]!.kind, 'done')
  assert.equal((denied[0] as { isError: boolean }).isError, true)
  assert.deepEqual(feed(antigravityParser(), [{ event: 'result', result: { status: 'ERROR', error: 'quota exceeded' } }]), [{ kind: 'error', message: 'quota exceeded' }])
  // A plain notice line (not JSON) is ignored.
  assert.deepEqual(antigravityParser().line('jetski: no output produced'), [])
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

function drive(Run: typeof CodexRun | typeof AntigravityRun, w: string, over: Partial<ConstructorParameters<typeof CodexRun>[0]> = {}) {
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

test('AntigravityRun: the prompt is one JSON line on stdin, events are normalised, resume uses the conversation id', async () => {
  const w = workspace()
  const d = drive(AntigravityRun, w)
  d.run.start('/apply x')
  const fin = (await d.until((e) => e.type === 'finished')) as Extract<RunEvent, { type: 'finished' }>
  assert.match(fin.result, /^got:/)
  assert.deepEqual(d.events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)[0], 'Let me look.')
  const seen = d.seen()
  assert.deepEqual(seen.argv.slice(0, 4), ['--input-format', 'stream-json', '--output-format', 'stream-json'])
  assert.equal(seen.argv.some((a) => BYPASS.test(a)), false)
  assert.equal(seen.argv.some((a) => a.includes('SECRET-RULES')), false) // never on the command line
  const sent = JSON.parse(seen.stdin.split('\n')[0]!) as { event: string; message: { content: string } }
  assert.equal(sent.event, 'user')
  assert.match(sent.message.content, /SECRET-RULES/)
  assert.match(fin.sessionId ?? '', /^[0-9a-f-]{36}$/)

  const again = drive(AntigravityRun, w)
  again.run.start('Yes', fin.sessionId!)
  await again.until((e) => e.type === 'finished')
  assert.ok(again.seen().argv.includes('--conversation') && again.seen().argv.includes(fin.sessionId!))
  assert.equal((JSON.parse(again.seen().stdin.split('\n')[0]!) as { message: { content: string } }).message.content, 'Yes')

  const err = drive(AntigravityRun, w)
  err.run.start('/apply FAIL')
  assert.equal(((await err.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, 'quota exceeded')

  const none = drive(AntigravityRun, w, { find: () => null })
  none.run.start('/apply x')
  assert.match(((await none.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /Antigravity CLI was not found/)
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
