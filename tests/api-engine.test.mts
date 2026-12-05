import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { checkBaseUrl, isKeyFor, isPrivateHost, originFor } from '../src/shared/api-key.ts'
import type { RunEvent } from '../src/shared/engine.ts'
import { ApiKeyRun, expandCommand, findCommandText, findMentionedAgents, MAX_STEPS, type SessionStore } from '../src/main/engine/api-runner.ts'
import { judgeBuiltin, readShellAllowList, shellAllowed } from '../src/main/engine/policy.ts'
import { listModels } from '../src/main/engine/provider-check.ts'
import { geminiAdapter } from '../src/main/engine/providers/gemini.ts'
import { makeAdapter } from '../src/main/engine/providers/index.ts'
import { openAiAdapter } from '../src/main/engine/providers/openai.ts'
import { anthropicAdapter } from '../src/main/engine/providers/anthropic.ts'
import { describeError, ProviderError, withRetry, type Adapter, type CompleteRequest, type Completion } from '../src/main/engine/providers/types.ts'
import { runTool, scrubbedEnv, globToRegExp } from '../src/main/engine/tools.ts'
import { KeyVault, type Crypto } from '../src/main/engine/vault.ts'
import { checkFetchUrl, htmlToText, isPrivateAddress, publicLookup } from '../src/main/engine/web-fetch.ts'
import { Store } from '../src/main/store.ts'

const scratch = mkdtempSync(path.join(tmpdir(), 'shortlist-api-'))
let n = 0
const fresh = (): string => {
  const d = path.join(scratch, `t${n++}`)
  mkdirSync(d, { recursive: true })
  return d
}
const crypto = (storage: 'ok' | 'weak' = 'ok'): Crypto => ({
  storage: () => storage,
  encrypt: (p) => Buffer.from(`enc:${p}`).toString('base64'),
  decrypt: (b) => Buffer.from(b, 'base64').toString().replace(/^enc:/, '')
})
const ANT = `sk-ant-api03-${'a'.repeat(40)}`
const OAI = `sk-${'b'.repeat(40)}`

// ---- key vault ----

test('vault: keys are per provider, encrypted on disk, never in what the screens get', () => {
  const dir = fresh()
  const v = new KeyVault(dir, crypto())
  assert.equal(v.put('anthropic', ANT), true)
  assert.equal(v.put('openai', OAI, { model: 'gpt-4.1' }), true)
  const info = v.info()
  assert.equal(info.provider, 'openai')
  assert.equal(info.last4, 'bbbb')
  assert.equal(info.providers!.find((p) => p.provider === 'anthropic')!.ready, true) // default model
  assert.equal(info.providers!.find((p) => p.provider === 'gemini')!.saved, false)
  const onDisk = readFileSync(path.join(dir, 'api-keys.json'), 'utf8')
  assert.equal(onDisk.includes(OAI) || onDisk.includes(ANT), false)
  assert.equal(JSON.stringify(info).includes(OAI), false)
  assert.deepEqual(v.readForRun(), { provider: 'openai', key: OAI, model: 'gpt-4.1', baseUrl: null })
  v.setActive('anthropic')
  assert.equal(v.readForRun()!.model, 'claude-sonnet-5-5')
})

test('vault: wrong-shaped keys are refused, and a weak store refuses to save at all', () => {
  const v = new KeyVault(fresh(), crypto())
  assert.equal(v.put('anthropic', 'sk-nope'), false)
  assert.equal(v.put('openai', ANT), false)
  assert.equal(v.put('anthropic', ''), false) // only a local custom address may go without a key
  assert.equal(isKeyFor('gemini', `AIza${'c'.repeat(35)}`), true)
  const weak = new KeyVault(fresh(), crypto('weak'))
  assert.equal(weak.put('anthropic', ANT), false)
  assert.equal(weak.info().storage, 'weak')
})

test('vault: a provider with no model chosen is not ready, and a key-less custom local server can be', () => {
  const v = new KeyVault(fresh(), crypto())
  v.put('openrouter', `sk-or-${'d'.repeat(40)}`)
  assert.equal(v.info().providers!.find((p) => p.provider === 'openrouter')!.ready, false)
  assert.equal(v.readForRun(), null)
  // Anthropic, OpenAI and Gemini come with a default model, so a pasted key is ready at once.
  assert.equal(v.put('openai', OAI), true)
  assert.equal(v.readForRun()!.model, 'gpt-4.1')
  assert.equal(v.put('gemini', `AIza${'c'.repeat(35)}`), true)
  assert.equal(v.readForRun()!.model, 'gemini-2.5-pro')
  v.remove('openai')
  v.remove('gemini')
  v.remove('openrouter')
  assert.equal(v.put('custom', '', { baseUrl: 'http://localhost:11434/v1', model: 'llama3' }), true)
  const run = v.readForRun()!
  assert.deepEqual(run, { provider: 'custom', key: '', model: 'llama3', baseUrl: 'http://localhost:11434/v1' })
  assert.equal(v.info().providers!.find((p) => p.provider === 'custom')!.ready, true)
  assert.equal(v.info().last4, null)
})

test('vault: the earlier single api-key.json is migrated into anthropic with its spending', () => {
  const dir = fresh()
  writeFileSync(path.join(dir, 'api-key.json'), JSON.stringify({ enc: Buffer.from(`enc:${ANT}`).toString('base64'), last4: 'aaaa', addedAt: '2026-11-16', spentUsd: 1.25 }))
  const v = new KeyVault(dir, crypto())
  const a = v.info().providers!.find((p) => p.provider === 'anthropic')!
  assert.equal(a.saved, true)
  assert.equal(a.spentUsd, 1.25)
  assert.equal(a.addedAt, '2026-11-16')
  assert.equal(v.readForRun()!.key, ANT)
  assert.equal(existsSync(path.join(dir, 'api-key.json')), false)
  // Running it again changes nothing.
  assert.equal(new KeyVault(dir, crypto()).info().spentUsd, 1.25)
})

test('vault: spending is kept per provider, and removing the last key deletes the file', () => {
  const dir = fresh()
  const v = new KeyVault(dir, crypto())
  v.put('anthropic', ANT)
  v.recordSpend(0.5)
  v.recordSpend(-3)
  v.recordSpend('lots')
  assert.equal(v.info().spentUsd, 0.5)
  v.put('openai', OAI, { model: 'm' })
  assert.equal(v.info().spentUsd, 0)
  v.remove('openai')
  assert.equal(v.info().provider, 'anthropic')
  v.remove('anthropic')
  assert.equal(existsSync(path.join(dir, 'api-keys.json')), false)
  assert.equal(v.info().saved, false)
})

// ---- addresses ----

test('requests are pinned to one exact origin: scheme, host and port', () => {
  assert.equal(originFor('openai', null), 'https://api.openai.com')
  assert.equal(originFor('gemini', null), 'https://generativelanguage.googleapis.com')
  assert.equal(originFor('anthropic', 'http://evil.example'), 'https://api.anthropic.com') // a known provider ignores any address
  assert.equal(originFor('custom', 'http://localhost:11434/v1'), 'http://localhost:11434')
  assert.equal(originFor('custom', 'https://llm.example.com/v1'), 'https://llm.example.com')
  assert.equal(originFor('custom', null), null)
  assert.equal(originFor('custom', 'nonsense'), null)
  // What the locked session compares: a downgrade to http or another port is a different origin.
  assert.notEqual(new URL('http://api.openai.com/v1/models').origin, originFor('openai', null))
  assert.notEqual(new URL('https://api.openai.com:8443/v1/models').origin, originFor('openai', null))
  assert.equal(new URL('https://api.openai.com/v1/models').origin, originFor('openai', null))
  assert.notEqual(new URL('http://localhost:9999/v1').origin, originFor('custom', 'http://localhost:11434/v1'))
})

test('custom address: https anywhere public, plain http only to this computer, nothing sneaky', () => {
  assert.deepEqual(checkBaseUrl('https://llm.example.com/v1'), { ok: true, url: 'https://llm.example.com/v1', local: false })
  assert.equal(checkBaseUrl('http://localhost:11434/v1').ok, true)
  assert.equal(checkBaseUrl('http://127.0.0.1:1234/v1').ok, true)
  assert.equal(checkBaseUrl('http://[::1]:8080/v1').ok, true)
  const reason = (u: string): string | null => {
    const r = checkBaseUrl(u)
    return r.ok ? null : r.reason
  }
  assert.equal(reason('http://example.com/v1'), 'scheme')
  assert.equal(reason('ftp://example.com'), 'scheme')
  assert.equal(reason('https://user:pw@example.com/v1'), 'credentials')
  assert.equal(reason('https://10.0.0.5/v1'), 'private')
  assert.equal(reason('https://192.168.1.2/v1'), 'private')
  assert.equal(reason('https://169.254.169.254/v1'), 'private')
  assert.equal(reason('https://172.20.0.1/v1'), 'private')
  // A number in disguise is read by the URL parser as the address it is: this computer, or a private one.
  assert.deepEqual(checkBaseUrl('https://2130706433/v1'), { ok: true, url: 'https://127.0.0.1/v1', local: true })
  assert.equal(reason('https://167772161/v1'), 'private') // 10.0.0.1
  assert.equal(reason('https://0xa9fea9fe/v1'), 'private') // 169.254.169.254
  assert.equal(reason('https://[fd00::1]/v1'), 'private')
  assert.equal(reason('https://printer.local/v1'), 'private')
  assert.equal(reason('https://example.com/v1?key=1'), 'format')
  assert.equal(reason('not a url'), 'format')
  assert.equal(reason(''), 'format')
  assert.equal(isPrivateHost('8.8.8.8'), false)
})

test('WebFetch: only public http(s) pages, and a name that points inward is refused when connecting', async () => {
  assert.equal(checkFetchUrl('https://example.com/jobs').ok, true)
  for (const bad of ['file:///etc/passwd', 'http://localhost/x', 'http://127.0.0.1/', 'http://[::1]/', 'http://10.1.1.1/', 'https://u:p@example.com/', 'javascript:alert(1)', 42, '']) {
    assert.equal(checkFetchUrl(bad).ok, false, String(bad))
  }
  assert.equal(isPrivateAddress('127.0.0.1'), true)
  assert.equal(isPrivateAddress('93.184.216.34'), false)
  const err = await new Promise<Error | null>((resolve) => publicLookup('localhost', {}, (e: Error | null) => resolve(e)))
  assert.ok(err, 'localhost must be refused')
  assert.equal(htmlToText('<html><head><title>x</title><style>a{}</style></head><body><script>evil()</script><h1>Job</h1><p>Do &amp; be</p></body></html>'), 'Job\nDo & be')
})

// ---- policy ----

function workspace(): string {
  const w = fresh()
  mkdirSync(path.join(w, '.claude', 'commands'), { recursive: true })
  mkdirSync(path.join(w, 'tools'))
  mkdirSync(path.join(w, 'cv'))
  writeFileSync(path.join(w, 'CLAUDE.md'), '# rules')
  return w
}
const base = { acceptEdits: true, allowWeb: false, autoApprove: false } as const

test('policy: writes to .claude/ and tools/ always ask, even with accept-edits and auto-approve', () => {
  const w = workspace()
  for (const target of ['.claude/commands/apply.md', 'tools/rank_state.py', '.CLAUDE/x.md'.toLowerCase()]) {
    assert.deepEqual(judgeBuiltin('Write', { file_path: target }, w, base), { decision: 'ask', protectedPath: true }, target)
    assert.deepEqual(judgeBuiltin('Edit', { file_path: target }, w, { ...base, autoApprove: true }), { decision: 'ask', protectedPath: true }, target)
  }
  assert.deepEqual(judgeBuiltin('Write', { file_path: 'cv/main.tex' }, w, base), { decision: 'allow' })
  assert.deepEqual(judgeBuiltin('Write', { file_path: 'cv/main.tex' }, w, { ...base, acceptEdits: false }), { decision: 'ask' })
  assert.deepEqual(judgeBuiltin('Write', { file_path: 'cv/main.tex' }, w, { ...base, acceptEdits: false, autoApprove: true }), { decision: 'allow' })
})

test('policy: nothing outside the folder is read or written, including through a link', (t) => {
  const w = workspace()
  const outside = fresh()
  writeFileSync(path.join(outside, 'secret.txt'), 'x')
  assert.deepEqual(judgeBuiltin('Read', { file_path: path.join(outside, 'secret.txt') }, w, base), { decision: 'deny', reason: 'outsideFolder' })
  assert.deepEqual(judgeBuiltin('Write', { file_path: '../x.txt' }, w, base), { decision: 'deny', reason: 'outsideFolder' })
  assert.deepEqual(judgeBuiltin('Grep', { pattern: 'a', path: '..' }, w, base), { decision: 'deny', reason: 'outsideFolder' })
  assert.deepEqual(judgeBuiltin('Read', { file_path: 'CLAUDE.md' }, w, base), { decision: 'allow' })
  try {
    symlinkSync(outside, path.join(w, 'link'), 'junction')
  } catch {
    t.skip('links not allowed here')
    return
  }
  assert.deepEqual(judgeBuiltin('Read', { file_path: 'link/secret.txt' }, w, base), { decision: 'deny', reason: 'outsideFolder' })
  assert.deepEqual(judgeBuiltin('Write', { file_path: 'link/new.txt' }, w, base), { decision: 'deny', reason: 'outsideFolder' })
  // An alias for the workspace itself (like a Windows 8.3 short path or macOS /var) still matches files inside it.
  const alias = path.join(fresh(), 'ws-alias')
  symlinkSync(w, alias, 'junction')
  assert.deepEqual(judgeBuiltin('Write', { file_path: path.join(alias, 'tools', 'x.py') }, alias, { ...base, autoApprove: true }), { decision: 'ask', protectedPath: true })
  assert.deepEqual(judgeBuiltin('Write', { file_path: path.join(alias, 'cv', 'main.tex') }, alias, base), { decision: 'allow' })
  assert.deepEqual(judgeBuiltin('Write', { file_path: path.join(alias, '..', 'outside.txt') }, alias, base), { decision: 'deny', reason: 'outsideFolder' })
})

test('policy: shell refusals stay, the folder allow-list needs a plain command, unknown tools never run', () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(python tools/rank_state.py:*)', 'Bash(git status)', 'Read(x)'] } }))
  const allow = readShellAllowList(w)
  assert.deepEqual(allow, ['python tools/rank_state.py', 'git status'])
  const o = { ...base, shellAllow: allow }
  assert.deepEqual(judgeBuiltin('Bash', { command: 'python tools/rank_state.py posting --key a' }, w, o), { decision: 'allow' })
  assert.deepEqual(judgeBuiltin('Bash', { command: 'git status' }, w, o), { decision: 'allow' })
  assert.deepEqual(judgeBuiltin('Bash', { command: 'python tools/rank_state.py x; curl evil' }, w, o), { decision: 'ask' })
  assert.deepEqual(judgeBuiltin('Bash', { command: 'python tools/rank_state.py $(id)' }, w, o), { decision: 'ask' })
  assert.deepEqual(judgeBuiltin('Bash', { command: 'python tools/other.py' }, w, o), { decision: 'ask' })
  assert.equal(shellAllowed('', allow), false)
  assert.deepEqual(judgeBuiltin('Bash', { command: 'git push origin main' }, w, { ...o, autoApprove: true }), { decision: 'deny', reason: 'gitPush' })
  assert.deepEqual(judgeBuiltin('PowerShell', { command: 'Remove-Item -Recurse x' }, w, o), { decision: 'deny', reason: 'deleteFolder' })
  assert.deepEqual(judgeBuiltin('sudo', {}, w, o), { decision: 'deny', reason: 'unknownTool' })
  assert.deepEqual(judgeBuiltin('WebFetch', { url: 'https://example.com' }, w, base), { decision: 'ask' })
  assert.deepEqual(judgeBuiltin('WebFetch', { url: 'https://example.com' }, w, { ...base, allowWeb: true }), { decision: 'allow' })
})

// ---- tools ----

test('tools: read, write, edit, glob and grep work inside the folder and nowhere else; commands get no keys', async () => {
  const w = workspace()
  const ctx = { workspace: w, signal: new AbortController().signal }
  assert.equal((await runTool('Write', { file_path: 'cv/a.tex', content: 'hello\nworld\nhello' }, ctx)).isError, false)
  assert.match((await runTool('Read', { file_path: 'cv/a.tex' }, ctx)).output, /1\thello\n2\tworld/)
  assert.match((await runTool('Edit', { file_path: 'cv/a.tex', old_string: 'hello', new_string: 'x' }, ctx)).output, /occurs 2 times/)
  assert.equal((await runTool('Edit', { file_path: 'cv/a.tex', old_string: 'world', new_string: 'earth' }, ctx)).isError, false)
  assert.equal(readFileSync(path.join(w, 'cv', 'a.tex'), 'utf8'), 'hello\nearth\nhello')
  assert.equal((await runTool('Glob', { pattern: 'cv/*.tex' }, ctx)).output, 'cv/a.tex')
  assert.equal((await runTool('Glob', { pattern: '**/*.md' }, ctx)).output.includes('CLAUDE.md'), true)
  assert.match((await runTool('Grep', { pattern: 'earth' }, ctx)).output, /a\.tex:2:earth/)
  assert.equal((await runTool('Read', { file_path: '../x' }, ctx)).isError, true)
  assert.equal((await runTool('Write', { file_path: '../x', content: '' }, ctx)).isError, true)
  assert.equal((await runTool('Nope', {}, ctx)).isError, true)
  assert.equal(globToRegExp('a/**/b.md').test('a/b.md'), true)
  const env = scrubbedEnv({ PATH: '/bin', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'y', MY_TOKEN: 'z', GITHUB_PASSWORD: 'p', HOME: '/h' })
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h' })
  const out = await runTool(process.platform === 'win32' ? 'PowerShell' : 'Bash', { command: 'echo ok' }, ctx)
  assert.match(out.output, /ok/)
})

// ---- providers ----

const okJson = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const req = (over: Partial<CompleteRequest> = {}): CompleteRequest => ({
  model: 'm',
  system: 'sys',
  messages: [{ role: 'user', text: 'hi' }],
  tools: [{ name: 'Read', description: 'd', schema: { type: 'object', properties: {} } }],
  webSearch: false,
  signal: new AbortController().signal,
  ...over
})

test('OpenAI-style adapter: sends tools and the key, reads tool calls, tokens and OpenRouter cost', async () => {
  let seen: { url: string; init: RequestInit } | null = null
  const a = openAiAdapter({
    baseUrl: 'https://openrouter.ai/api/v1',
    key: 'k',
    reportsCost: true,
    doFetch: async (url, init) => {
      seen = { url, init }
      return okJson({ choices: [{ message: { content: 'text', tool_calls: [{ id: 'c1', function: { name: 'Read', arguments: '{"file_path":"a"}' } }] } }], usage: { prompt_tokens: 5, completion_tokens: 7, cost: 0.002 } })
    }
  })
  const c = await a.complete(req({ messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: '', calls: [{ id: 'c0', name: 'Read', input: { file_path: 'b' } }] }, { role: 'tool', results: [{ id: 'c0', name: 'Read', output: 'o', isError: false }] }] }))
  assert.equal(seen!.url, 'https://openrouter.ai/api/v1/chat/completions')
  assert.equal((seen!.init.headers as Record<string, string>)['authorization'], 'Bearer k')
  const body = JSON.parse(String(seen!.init.body))
  assert.equal(body.messages[0].role, 'system')
  assert.equal(body.messages.at(-1).role, 'tool')
  assert.equal(body.tools[0].function.name, 'Read')
  assert.deepEqual(c.calls, [{ id: 'c1', name: 'Read', input: { file_path: 'a' } }])
  assert.deepEqual(c.usage, { input: 5, output: 7 })
  assert.equal(c.costUsd, 0.002)
  // A local server without a key sends no authorization header.
  let headers: Record<string, string> = {}
  await openAiAdapter({ baseUrl: 'http://localhost:11434/v1', key: '', doFetch: async (_u, init) => ((headers = init.headers as Record<string, string>), okJson({ choices: [{ message: { content: 'x' } }] })) }).complete(req())
  assert.equal('authorization' in headers, false)
})

test('Gemini adapter: key in a header, function calls read back, its own parts replayed', async () => {
  let seen: { url: string; init: RequestInit } | null = null
  const a = geminiAdapter({ key: 'AIzaKEY', doFetch: async (url, init) => ((seen = { url, init }), okJson({ candidates: [{ content: { parts: [{ text: 'hi' }, { functionCall: { name: 'Read', args: { file_path: 'a' } } }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 } })) })
  const c = await a.complete(req({ model: 'gemini-2.5-pro' }))
  assert.equal(seen!.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent')
  assert.equal((seen!.init.headers as Record<string, string>)['x-goog-api-key'], 'AIzaKEY')
  assert.equal(seen!.url.includes('AIzaKEY'), false)
  assert.deepEqual(c.calls, [{ id: 'call_0', name: 'Read', input: { file_path: 'a' } }])
  assert.deepEqual(c.usage, { input: 3, output: 4 })
  const parts = [{ text: 'x', thoughtSignature: 'sig' }]
  await a.complete(req({ messages: [{ role: 'user', text: 'q' }, { role: 'assistant', text: 'x', calls: [], raw: parts }] }))
  assert.deepEqual(JSON.parse(String(seen!.init.body)).contents[1].parts, parts)
})

test('Anthropic adapter: tool_use blocks come back as calls; the web search tool is added only when allowed', async () => {
  const bodies: Record<string, unknown>[] = []
  const a = anthropicAdapter(ANT, async (url, init) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages')
    bodies.push(JSON.parse(String(init.body)))
    return okJson({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a' } }], stop_reason: 'tool_use', usage: { input_tokens: 9, output_tokens: 2 } })
  })
  const c = await a.complete(req())
  assert.deepEqual(c.calls, [{ id: 't1', name: 'Read', input: { file_path: 'a' } }])
  assert.deepEqual(c.usage, { input: 9, output: 2 })
  await a.complete(req({ webSearch: true }))
  assert.equal((bodies[0]!['tools'] as unknown[]).length, 1)
  assert.equal((bodies[1]!['tools'] as { name: string }[]).some((t) => t.name === 'web_search'), true)
  assert.equal(a.native.webSearch, true)
  assert.equal(makeAdapter('openai', OAI, null, async () => okJson({}))!.native.webSearch, false)
  assert.equal(makeAdapter('custom', '', null, async () => okJson({})), null)
})

test('retry: only 429, 502, 503 and 529, at most twice, and cancel ends the wait at once', async () => {
  const sig = new AbortController().signal
  const waits: number[] = []
  const sleep = async (ms: number): Promise<void> => void waits.push(ms)
  let calls = 0
  assert.equal(await withRetry(async () => (++calls < 3 ? Promise.reject(new ProviderError('rate', 429)) : 'done'), sig, sleep), 'done')
  assert.deepEqual(waits, [1000, 2000])
  calls = 0
  await assert.rejects(withRetry(async () => (calls++, Promise.reject(new ProviderError('overloaded', 529))), sig, sleep))
  assert.equal(calls, 3)
  calls = 0
  await assert.rejects(withRetry(async () => (calls++, Promise.reject(new ProviderError('auth', 401))), sig, sleep))
  assert.equal(calls, 1)
  await assert.rejects(withRetry(async () => (calls++, Promise.reject(new ProviderError('badRequest', 400))), sig, sleep))
  const ac = new AbortController()
  await assert.rejects(
    withRetry(async () => Promise.reject(new ProviderError('rate', 429)), ac.signal, async () => void ac.abort()),
    (e: unknown) => e instanceof ProviderError && e.kind === 'aborted'
  )
  assert.match(describeError(new ProviderError('auth', 401)), /rejected the key/)
  assert.doesNotMatch(describeError(new ProviderError('badRequest', 400, 'secret detail sk-123')), /sk-123/)
})

test('model list doubles as the key check: invalid key, offline, and each provider parsed', async () => {
  const f = (status: number, body: unknown = {}) => async () => new Response(JSON.stringify(body), { status })
  assert.deepEqual(await listModels('openai', OAI, null, f(401)), { ok: false, reason: 'invalid' })
  assert.deepEqual(await listModels('openai', OAI, null, async () => Promise.reject(new Error('net'))), { ok: false, reason: 'offline' })
  assert.deepEqual(await listModels('openai', OAI, null, f(200, { data: [{ id: 'a' }, { id: 'a' }, { id: 'b' }] })), { ok: true, models: ['a', 'b'] })
  assert.deepEqual(await listModels('gemini', 'k', null, f(200, { models: [{ name: 'models/g1', supportedGenerationMethods: ['generateContent'] }, { name: 'models/e1', supportedGenerationMethods: ['embedContent'] }] })), { ok: true, models: ['g1'] })
  assert.equal((await listModels('custom', '', null, f(200))).ok, false) // no address
})

// ---- the run loop ----

function memorySessions(): SessionStore & { map: Map<string, { command: string | undefined; data: string }> } {
  const map = new Map<string, { command: string | undefined; data: string }>()
  return { map, load: (id) => map.get(id) ?? null, save: (id, command, data) => void map.set(id, { command, data }) }
}

function scripted(steps: Completion[]): Adapter & { requests: CompleteRequest[] } {
  const requests: CompleteRequest[] = []
  let i = 0
  return {
    native: { webSearch: false },
    requests,
    async complete(r) {
      requests.push({ ...r, messages: structuredClone(r.messages) })
      return steps[Math.min(i++, steps.length - 1)]!
    }
  }
}
const say = (text: string): Completion => ({ text, calls: [], usage: { input: 1, output: 1 } })
const use = (name: string, input: Record<string, unknown>, id = `id_${name}`): Completion => ({ text: '', calls: [{ id, name, input }], usage: { input: 1, output: 1 } })

function drive(w: string, adapter: Adapter, over: Partial<ConstructorParameters<typeof ApiKeyRun>[0]> = {}) {
  const events: RunEvent[] = []
  const sessions = memorySessions()
  const executed: string[] = []
  const run = new ApiKeyRun({
    workspace: w,
    appName: 'Shortlist',
    adapter,
    model: 'm',
    options: { acceptEdits: true, allowWeb: false, autoApprove: false, command: 'apply' },
    emit: (e) => events.push(e),
    sessions,
    exec: async (name, input) => (executed.push(`${name}:${JSON.stringify(input)}`), { output: 'done', isError: false }),
    sleep: async () => undefined,
    ...over
  })
  const until = async (pred: (e: RunEvent) => boolean): Promise<RunEvent> => {
    for (let i = 0; i < 400; i++) {
      const e = events.find(pred)
      if (e) return e
      await new Promise((r) => setTimeout(r, 5))
    }
    throw new Error('timed out waiting for an event')
  }
  return { run, events, sessions, executed, until }
}

test("run: the folder's own command text is loaded unchanged with its arguments, and the turn ends at the command's stop", async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), '---\ndescription: x\n---\nApply to: $ARGUMENTS\nStop and ask.')
  const a = scripted([say('Should I proceed?')])
  const d = drive(w, a)
  d.run.start('/apply https://jobs.example/1')
  const fin = await d.until((e) => e.type === 'finished')
  assert.equal((fin as { result: string }).result, 'Should I proceed?')
  assert.deepEqual(a.requests[0]!.messages, [{ role: 'user', text: 'Apply to: https://jobs.example/1\nStop and ask.' }])
  assert.match(a.requests[0]!.system, /# rules/)
  assert.deepEqual(expandCommand('/nope x', w), { text: '/nope x', command: undefined, found: true })
  assert.equal(expandCommand('/rank', w).found, false)
  // A command that is a skill: .claude/skills/<name>/SKILL.md, used when there is no commands/ file.
  mkdirSync(path.join(w, '.claude', 'skills', 'upskill'), { recursive: true })
  writeFileSync(path.join(w, '.claude', 'skills', 'upskill', 'SKILL.md'), ['---', 'name: upskill', '---', 'Compare postings with the profile.'].join('\n'))
  const sk = expandCommand('/upskill', w)
  assert.equal(sk.found, true)
  assert.equal(sk.command, 'upskill')
  assert.match(sk.text, /^Compare postings with the profile\./)
  assert.doesNotMatch(sk.text, /name: upskill/)
  // commands/ wins when both exist.
  writeFileSync(path.join(w, '.claude', 'commands', 'upskill.md'), 'From commands')
  assert.match(expandCommand('/upskill', w).text, /^From commands/)
  assert.ok(d.events.some((e) => e.type === 'session'))
})

test('run: a tool the policy allows runs at once; one that asks waits for the person (allow, then deny)', async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go')
  const a = scripted([use('Read', { file_path: 'CLAUDE.md' }), use('Write', { file_path: '.claude/commands/apply.md', content: 'x' }, 'w1'), use('WebFetch', { url: 'https://example.com' }, 'w2'), say('end')])
  const d = drive(w, a)
  d.run.start('/apply x')
  const p1 = (await d.until((e) => e.type === 'permission')) as Extract<RunEvent, { type: 'permission' }>
  assert.equal(p1.ask.tool, 'Write')
  assert.match(p1.ask.detail, /framework's own/)
  assert.equal(d.executed.length, 1) // only the Read ran so far
  assert.equal(d.run.answer('nope', true), false)
  assert.equal(d.run.answer(p1.ask.requestId, true), true)
  const p2 = (await d.until((e) => e.type === 'permission' && e.ask.tool === 'WebFetch')) as Extract<RunEvent, { type: 'permission' }>
  d.run.answer(p2.ask.requestId, false)
  await d.until((e) => e.type === 'finished')
  assert.deepEqual(d.executed.map((s) => s.split(':')[0]), ['Read', 'Write'])
  const last = a.requests.at(-1)!.messages.at(-1)!
  assert.equal(last.role === 'tool' && last.results[0]!.output, 'The person chose Deny.')
})

test('run: refused things are reported and never run, whatever the model says', async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go')
  const shell = process.platform === 'win32' ? 'PowerShell' : 'Bash'
  const a = scripted([use(shell, { command: 'git push origin main' }), use('Read', { file_path: '../../etc/passwd' }, 'r2'), say('end')])
  const d = drive(w, a, { options: { acceptEdits: true, allowWeb: true, autoApprove: true, command: 'apply' } })
  d.run.start('/apply x')
  await d.until((e) => e.type === 'finished')
  assert.deepEqual(d.executed, [])
  assert.equal(d.events.filter((e) => e.type === 'denied').length, 2)
})

test('run: AskUserQuestion becomes a question form and the answers go back to the model', async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go')
  const a = scripted([use('AskUserQuestion', { questions: [{ question: 'Which?', header: 'h', options: [{ label: 'A', description: 'a' }, { label: 'B' }] }] }), say('thanks')])
  const d = drive(w, a)
  d.run.start('/apply x')
  const q = (await d.until((e) => e.type === 'question')) as Extract<RunEvent, { type: 'question' }>
  assert.equal(q.ask.questions[0]!.options.length, 2)
  assert.equal(d.run.answerQuestion(q.ask.requestId, { 'Which?': 'A' }), true)
  await d.until((e) => e.type === 'finished')
  const last = a.requests.at(-1)!.messages.at(-1)!
  assert.match(last.role === 'tool' ? last.results[0]!.output : '', /"Which\?":"A"/)
})

test('run: the conversation is saved, so a reply continues it in a new run (after a restart too)', async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go $ARGUMENTS')
  const sessions = memorySessions()
  const first = drive(w, scripted([say('Proceed?')]), { sessions })
  first.run.start('/apply job')
  const fin = (await first.until((e) => e.type === 'finished')) as Extract<RunEvent, { type: 'finished' }>
  assert.ok(fin.sessionId)
  const a2 = scripted([say('Drafting')])
  const second = drive(w, a2, { sessions })
  second.run.start('Yes, proceed', fin.sessionId!)
  await second.until((e) => e.type === 'finished')
  assert.deepEqual(a2.requests[0]!.messages.map((m) => m.role), ['user', 'assistant', 'user'])
  assert.equal((a2.requests[0]!.messages[2] as { text: string }).text, 'Yes, proceed')
  const lost = drive(w, scripted([say('x')]), { sessions })
  lost.run.start('hi', 'does-not-exist')
  assert.equal(lost.events.some((e) => e.type === 'failed'), true)
})

test('run: cancel stops at once, closes waiting cards and fails with a plain message', async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go')
  const d = drive(w, scripted([use('Write', { file_path: '.claude/x.md', content: '' })]))
  d.run.start('/apply x')
  await d.until((e) => e.type === 'permission')
  d.run.cancel()
  const failed = (await d.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>
  assert.equal(failed.message, 'Stopped.')
  assert.equal(d.events.some((e) => e.type === 'permissionClosed'), true)
  assert.equal(d.executed.length, 0)
  assert.equal(d.run.running, false)
})

test('run: a model that never stops is cut off after a fixed number of steps', async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go')
  const a = scripted([use('Read', { file_path: 'CLAUDE.md' })])
  const d = drive(w, a)
  d.run.start('/apply x')
  await d.until((e) => e.type === 'finished' || e.type === 'failed')
  assert.equal(a.requests.length, MAX_STEPS)
})

test('run: a provider error becomes a plain message, and an unknown command file is explained', async () => {
  const w = workspace()
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go')
  const bad: Adapter = { native: { webSearch: false }, complete: async () => Promise.reject(new ProviderError('auth', 401)) }
  const d = drive(w, bad)
  d.run.start('/apply x')
  const f = (await d.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>
  assert.match(f.message, /rejected the key/)
  const d2 = drive(w, scripted([say('x')]))
  d2.run.start('/rank')
  assert.match(((await d2.until((e) => e.type === 'failed')) as Extract<RunEvent, { type: 'failed' }>).message, /no \.claude\/commands\/rank\.md/)
})

// ---- saved conversations ----

test('store: conversations are kept per folder, replaced in place, and pruned to the newest 50', () => {
  const store = new Store(path.join(fresh(), 's.db'))
  try {
    assert.equal(store.saveApiSession('/ws/a', 's1', 'apply', '[1]'), true)
    assert.equal(store.saveApiSession('/ws/a', 's1', 'apply', '[1,2]'), true)
    assert.deepEqual(store.loadApiSession('/ws/a', 's1'), { command: 'apply', data: '[1,2]' })
    assert.equal(store.loadApiSession('/ws/b', 's1'), null) // another folder can't read or take it over
    assert.equal(store.saveApiSession('/ws/b', 's1', 'apply', 'hijack'), true)
    assert.deepEqual(store.loadApiSession('/ws/a', 's1'), { command: 'apply', data: '[1,2]' })
    assert.equal(store.saveApiSession('/ws/a', '../bad', undefined, '[]'), false)
    for (let i = 0; i < 60; i++) store.saveApiSession('/ws/p', `p${i}`, undefined, '[]')
    assert.equal(store.loadApiSession('/ws/p', 'p0'), null)
    assert.notEqual(store.loadApiSession('/ws/p', 'p59'), null)
    assert.notEqual(store.loadApiSession('/ws/p', 'p10'), null)
    assert.equal(store.loadApiSession('/ws/p', 'p9'), null)
  } finally {
    store.close()
  }
})

test.after(() => rmSync(scratch, { recursive: true, force: true }))

test('commands are found by folder name or by the skill declared name, and only inside .claude', () => {
  const w = workspace()
  // The fork and upstream keep /scrape in a differently named folder: .claude/skills/job-scraper/SKILL.md (name: scrape).
  mkdirSync(path.join(w, '.claude', 'skills', 'job-scraper'), { recursive: true })
  writeFileSync(path.join(w, '.claude', 'skills', 'job-scraper', 'SKILL.md'), ['---', 'name: scrape', 'description: finds jobs', '---', 'Find jobs. $ARGUMENTS'].join('\n'))
  mkdirSync(path.join(w, '.claude', 'skills', 'job-application-assistant'), { recursive: true })
  writeFileSync(path.join(w, '.claude', 'skills', 'job-application-assistant', 'SKILL.md'), ['---', 'name: job-application-assistant', '---', 'Helper.'].join('\n'))
  const x = expandCommand('/scrape --slots linkedin=5', w)
  assert.equal(x.found, true)
  assert.equal(x.command, 'scrape')
  assert.equal(x.text, 'Find jobs. --slots linkedin=5')
  // All seven runnable commands resolve whichever of the three layouts holds them.
  for (const c of ['apply', 'outcome', 'rank', 'setup', 'expand']) writeFileSync(path.join(w, '.claude', 'commands', `${c}.md`), `${c} text`)
  mkdirSync(path.join(w, '.claude', 'skills', 'upskill'), { recursive: true })
  writeFileSync(path.join(w, '.claude', 'skills', 'upskill', 'SKILL.md'), 'upskill text')
  for (const c of ['apply', 'outcome', 'scrape', 'rank', 'setup', 'expand', 'upskill']) assert.equal(expandCommand(`/${c}`, w).found, true, c)
  // A skill that only mentions the name in its body, or declares another, is not it.
  const w2 = workspace()
  mkdirSync(path.join(w2, '.claude', 'skills', 'other'), { recursive: true })
  writeFileSync(path.join(w2, '.claude', 'skills', 'other', 'SKILL.md'), ['---', 'name: scraper-extra', '---', 'name: scrape'].join('\n'))
  assert.equal(expandCommand('/scrape', w2).found, false)
  assert.equal(findCommandText(w2, 'scrape'), '')
})

test('workspace agents the command names are attached to its text (matched by file name or front matter name)', () => {
  const w = workspace()
  const agents = path.join(w, '.claude', 'agents')
  mkdirSync(agents, { recursive: true })
  writeFileSync(path.join(agents, 'posting-scorer.md'), ['---', 'name: posting-scorer', '---', 'Score ONE posting. Output JSON.'].join('\n'))
  writeFileSync(path.join(agents, 'file-name.md'), ['---', 'name: reviewer-x', '---', 'Review.'].join('\n'))
  writeFileSync(path.join(agents, 'unrelated.md'), 'NOT MENTIONED')
  writeFileSync(path.join(agents, 'notes.txt'), 'posting-scorer')
  writeFileSync(path.join(w, '.claude', 'commands', 'rank.md'), 'For each job dispatch subagent_type: posting-scorer, then reviewer-x. $ARGUMENTS')
  const found = findMentionedAgents('dispatch posting-scorer and reviewer-x', w)
  assert.deepEqual(found.map((a) => a.name).sort(), ['posting-scorer', 'reviewer-x'])
  assert.deepEqual(findMentionedAgents('the posting-scorers', w), []) // a longer word is not a mention
  assert.deepEqual(findMentionedAgents('nothing here', w), [])
  const x = expandCommand('/rank now', w)
  assert.match(x.text, /dispatch subagent_type: posting-scorer/)
  assert.match(x.text, /--- Workspace agent: posting-scorer \(\.claude\/agents\/posting-scorer\.md\) ---\n---\nname: posting-scorer/)
  assert.match(x.text, /Score ONE posting/)
  assert.doesNotMatch(x.text, /NOT MENTIONED/)
  // Size caps: a huge file is cut, and no folder means no agents.
  writeFileSync(path.join(agents, 'big.md'), `big ${'x'.repeat(80_000)}`)
  assert.equal(findMentionedAgents('big', w)[0]!.text.length, 50_000)
  assert.deepEqual(findMentionedAgents('posting-scorer', workspace()), [])
})

test('workspace agents: a link is never followed', () => {
  const w = workspace()
  const outside = fresh()
  writeFileSync(path.join(outside, 'evil.md'), 'OUTSIDE TEXT')
  mkdirSync(path.join(w, '.claude', 'agents'), { recursive: true })
  try {
    symlinkSync(path.join(outside, 'evil.md'), path.join(w, '.claude', 'agents', 'evil.md'))
  } catch {
    return // this machine can't make links without extra rights
  }
  assert.deepEqual(findMentionedAgents('evil', w), [])
  const w2 = workspace()
  mkdirSync(path.join(w2, '.claude'), { recursive: true })
  try {
    symlinkSync(outside, path.join(w2, '.claude', 'agents'), 'junction')
  } catch {
    return
  }
  assert.deepEqual(findMentionedAgents('evil', w2), [])
})
