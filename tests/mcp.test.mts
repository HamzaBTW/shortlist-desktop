import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { RunEvent } from '../src/shared/engine.ts'
import { launchSpec, MCP_MAX_SERVERS, parseMcpToolName, splitArgs, usableToolName, validateServer } from '../src/shared/mcp.ts'
import { ApiKeyRun, type SessionStore } from '../src/main/engine/api-runner.ts'
import { connectServer, killAllMcp, liveMcpProcesses, McpError, McpSessionManager, simplifySchema, type ConnectDeps } from '../src/main/engine/mcp-client.ts'
import { McpStore, type ResolvedServer } from '../src/main/engine/mcp-store.ts'
import { judgeBuiltin, type BuiltinOptions } from '../src/main/engine/policy.ts'
import type { Adapter, CompleteRequest, Completion } from '../src/main/engine/providers/types.ts'
import type { Crypto } from '../src/main/engine/vault.ts'

const scratch = mkdtempSync(path.join(tmpdir(), 'shortlist-mcp-'))
let n = 0
const fresh = (): string => {
  const d = path.join(scratch, `t${n++}`)
  mkdirSync(d, { recursive: true })
  return d
}
const MOCK = fileURLToPath(new URL('./fixtures/mock-mcp-stdio.mjs', import.meta.url))
const crypto = (storage: 'ok' | 'weak' = 'ok'): Crypto => ({
  storage: () => storage,
  encrypt: (p) => Buffer.from(`enc:${p}`).toString('base64'),
  decrypt: (b) => Buffer.from(b, 'base64').toString().replace(/^enc:/, '')
})
// Plain fetch with the app's own rules (no redirects) stands in for the locked session.
const plainFetch = (url: string, init: RequestInit): Promise<Response> => fetch(url, { ...init, redirect: 'error' })
const deps: ConnectDeps = { appName: 'Shortlist', fetchFor: () => plainFetch }
const noSignal = new AbortController().signal

const stdioServer = (over: Partial<ResolvedServer> = {}): ResolvedServer => ({
  id: 's1',
  name: 'mock',
  webSearch: false,
  transport: 'stdio',
  command: process.execPath,
  args: [MOCK],
  url: null,
  secretEnv: null,
  secret: null,
  ...over
})

after(() => {
  killAllMcp()
})

// ---- config checks ----

test('validateServer: names, transports, addresses and secrets are checked before anything is stored', () => {
  const ok = validateServer({ name: 'brave-search', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], secretEnv: 'BRAVE_API_KEY', secret: 'abc123', webSearch: true })
  assert.equal(ok.ok, true)
  if (ok.ok) assert.deepEqual([ok.value.enabled, ok.value.webSearch, ok.value.secretEnv], [false, true, 'BRAVE_API_KEY']) // off until switched on
  for (const name of ['', 'has space', 'a'.repeat(41), 'a__b', 'x/y', 42]) assert.deepEqual(validateServer({ name, transport: 'stdio', command: 'x' }), { ok: false, reason: 'name' })
  assert.deepEqual(validateServer({ name: 'a', transport: 'ftp' }), { ok: false, reason: 'transport' })
  assert.deepEqual(validateServer({ name: 'a', transport: 'stdio', command: '' }), { ok: false, reason: 'command' })
  assert.deepEqual(validateServer({ name: 'a', transport: 'stdio', command: 'x', args: Array(21).fill('a') }), { ok: false, reason: 'args' })
  assert.deepEqual(validateServer({ name: 'a', transport: 'stdio', command: 'x', args: ['a\nb'] }), { ok: false, reason: 'args' })
  assert.deepEqual(validateServer({ name: 'a', transport: 'stdio', command: 'x', secret: 'k' }), { ok: false, reason: 'secretEnv' }) // a secret needs a variable
  assert.deepEqual(validateServer({ name: 'a', transport: 'stdio', command: 'x', secretEnv: 'bad name', secret: 'k' }), { ok: false, reason: 'secretEnv' })
  assert.deepEqual(validateServer({ name: 'a', transport: 'stdio', command: 'x', secretEnv: 'K', secret: 'a\nb' }), { ok: false, reason: 'secret' })
  assert.equal(validateServer({ name: 'a', transport: 'http', url: 'https://search.example.com/mcp' }).ok, true)
  assert.equal(validateServer({ name: 'a', transport: 'http', url: 'http://localhost:8931/mcp' }).ok, true)
  assert.equal(validateServer({ name: 'a', transport: 'http', url: 'http://[::1]:8931/mcp' }).ok, true)
  for (const url of ['http://example.com/mcp', 'https://user:pw@example.com/mcp', 'https://192.168.1.5/mcp', 'https://10.0.0.2/mcp', 'https://169.254.169.254/', 'ftp://x.com/', 'nonsense', 'https://example.com/mcp?x=1']) {
    assert.deepEqual(validateServer({ name: 'a', transport: 'http', url }), { ok: false, reason: 'url' }, url)
  }
})

test('tool names: mcp__server__tool parses only when unambiguous, and over-long or odd names are unusable', () => {
  assert.deepEqual(parseMcpToolName('mcp__brave-search__web_search'), { server: 'brave-search', tool: 'web_search' })
  for (const bad of ['Read', 'mcp__a', 'mcp__a__b__c', 'mcp____t', 'mcp__a b__t', 'x__a__t']) assert.equal(parseMcpToolName(bad), null, bad)
  assert.equal(usableToolName('srv', 'search'), true)
  assert.equal(usableToolName('srv', 'a__b'), false)
  assert.equal(usableToolName('srv', 'has space'), false)
  assert.equal(usableToolName('s'.repeat(40), 't'.repeat(30)), false) // over 64 characters in all
  assert.deepEqual(splitArgs('  -y   pkg@latest '), ['-y', 'pkg@latest'])
})

test('launchSpec: never a shell; on Windows npx goes through cmd.exe with plain arguments only', () => {
  assert.deepEqual(launchSpec('uvx', ['x'], 'linux'), { file: 'uvx', args: ['x'] })
  assert.deepEqual(launchSpec('npx', ['-y', 'pkg@1'], 'win32'), { file: 'cmd.exe', args: ['/d', '/s', '/c', 'npx.cmd', '-y', 'pkg@1'] })
  assert.deepEqual(launchSpec('node.exe', ['a b'], 'win32'), { file: 'node.exe', args: ['a b'] })
  assert.equal(launchSpec('npx', ['-y', 'pkg & calc'], 'win32'), null)
  assert.equal(launchSpec('npx', ['%PATH%'], 'win32'), null)
  assert.equal(launchSpec('npx', ['"x"'], 'win32'), null)
})

test('simplifySchema keeps only what every provider accepts', () => {
  const s = simplifySchema({ type: 'object', $schema: 'x', additionalProperties: false, properties: { q: { type: ['string', 'null'], description: 'd', pattern: '.*' }, n: { anyOf: [{ type: 'number' }] }, tags: { type: 'array', items: { type: 'string' } } }, required: ['q', 'ghost'] })
  assert.deepEqual(s, { type: 'object', properties: { q: { type: 'string', description: 'd' }, n: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['q'] })
  assert.deepEqual(simplifySchema(null), { type: 'object', properties: {} })
})

// ---- the config store ----

test('store: empty by default; a secret is encrypted on disk and never in what the screens get', () => {
  const dir = fresh()
  const store = new McpStore(dir, crypto())
  assert.deepEqual(store.list(), [])
  assert.deepEqual(store.enabled(), [])
  const r = store.add({ name: 'brave-search', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], secretEnv: 'BRAVE_API_KEY', secret: 'BSA-very-secret-123', webSearch: true })
  assert.equal(r.ok, true)
  const view = store.list()[0]!
  assert.equal(view.hasSecret, true)
  assert.equal(view.enabled, false)
  assert.equal(JSON.stringify(store.list()).includes('BSA-very-secret-123'), false)
  assert.equal(readFileSync(path.join(dir, 'mcp-servers.json'), 'utf8').includes('BSA-very-secret-123'), false)
  assert.deepEqual(store.enabled(), []) // added disabled
  store.setEnabled(view.id, true)
  const run = store.enabled()
  assert.equal(run.length, 1)
  assert.equal(run[0]!.secret, 'BSA-very-secret-123') // main process only
  assert.equal(store.get(view.id)!.secret, 'BSA-very-secret-123')
  assert.deepEqual(new McpStore(dir, crypto()).list(), store.list()) // survives a restart
  store.remove(view.id)
  assert.deepEqual(store.list(), [])
  assert.equal(store.exists(), false)
})

test('store: a weak secret store refuses secrets (but a server without one is fine), duplicates and the 12-server cap are refused', () => {
  const weak = new McpStore(fresh(), crypto('weak'))
  assert.deepEqual(weak.add({ name: 'a', transport: 'stdio', command: 'x', secretEnv: 'K', secret: 'abcd' }), { ok: false, reason: 'storage' })
  assert.equal(weak.add({ name: 'a', transport: 'stdio', command: 'x' }).ok, true)
  assert.deepEqual(weak.add({ name: 'A', transport: 'stdio', command: 'x' }), { ok: false, reason: 'duplicate' })
  const store = new McpStore(fresh(), crypto())
  for (let i = 0; i < MCP_MAX_SERVERS; i++) assert.equal(store.add({ name: `s${i}`, transport: 'http', url: `https://h${i}.example.com/mcp` }).ok, true)
  assert.deepEqual(store.add({ name: 'one-more', transport: 'http', url: 'https://x.example.com/mcp' }), { ok: false, reason: 'limit' })
  // Bad input never reaches the file.
  assert.deepEqual(store.add({ name: 'bad name', transport: 'http', url: 'https://x.example.com/mcp' }), { ok: false, reason: 'name' })
})

test('store: a damaged or hand-edited file is read safely; a secret that cannot be decrypted leaves the server out of runs', () => {
  const dir = fresh()
  writeFileSync(path.join(dir, 'mcp-servers.json'), '{ not json')
  assert.deepEqual(new McpStore(dir, crypto()).list(), [])
  writeFileSync(path.join(dir, 'mcp-servers.json'), JSON.stringify({ version: 1, servers: [{ id: 'a', name: 'ok', enabled: true, transport: 'http', url: 'https://x.example.com/mcp' }, { id: 'b', name: 'bad__name', enabled: true, transport: 'stdio', command: 'x' }, { id: 'c', name: 'lan', enabled: true, transport: 'http', url: 'http://192.168.1.9/mcp' }] }))
  assert.deepEqual(new McpStore(dir, crypto()).list().map((s) => s.name), ['ok'])
  const dir2 = fresh()
  new McpStore(dir2, crypto()).add({ name: 'k', transport: 'stdio', command: 'x', secretEnv: 'K', secret: 'abcd', enabled: true })
  assert.equal(new McpStore(dir2, crypto()).enabled().length, 1)
  assert.deepEqual(new McpStore(dir2, crypto('weak')).enabled(), []) // the store went weak: no secret is decrypted
})

// ---- policy ----

const base: BuiltinOptions = { acceptEdits: true, allowWeb: false, autoApprove: false, command: 'apply', mcp: { 'brave-search': { webSearch: true }, notes: { webSearch: false }, 'my-indeed': { webSearch: false } } }
const ws = fresh()

test('policy: a search server asks by default and goes ahead only when web lookups are allowed; other servers always ask', () => {
  const t = 'mcp__brave-search__web_search'
  assert.deepEqual(judgeBuiltin(t, { q: 'x' }, ws, base), { decision: 'ask' })
  assert.deepEqual(judgeBuiltin(t, { q: 'x' }, ws, { ...base, allowWeb: true }), { decision: 'allow' })
  assert.deepEqual(judgeBuiltin('mcp__notes__add', {}, ws, { ...base, allowWeb: true }), { decision: 'ask' })
  assert.deepEqual(judgeBuiltin('mcp__notes__add', {}, ws, { ...base, autoApprove: true }), { decision: 'allow' }) // the person's own "go ahead" switch
})

test('policy: a server that is not connected, or a name that does not parse, is never run', () => {
  assert.deepEqual(judgeBuiltin('mcp__ghost__x', {}, ws, base), { decision: 'deny', reason: 'unknownTool' })
  assert.deepEqual(judgeBuiltin('mcp__brave-search__a__b', {}, ws, base), { decision: 'deny', reason: 'unknownTool' })
  assert.deepEqual(judgeBuiltin('mcp__brave-search__x', {}, ws, { ...base, mcp: undefined }), { decision: 'deny', reason: 'unknownTool' })
})

test('policy: the Indeed rules come first, so the résumé is refused even with auto-approve and a search server', () => {
  const resume = 'mcp__my-indeed__get_resume'
  assert.deepEqual(judgeBuiltin(resume, {}, ws, base), { decision: 'deny', reason: 'indeedResume' })
  assert.deepEqual(judgeBuiltin(resume, {}, ws, { ...base, autoApprove: true, allowWeb: true }), { decision: 'deny', reason: 'indeedResume' })
  assert.deepEqual(judgeBuiltin('mcp__my-indeed__get_company_data', {}, ws, { ...base, command: 'rank' }), { decision: 'deny', reason: 'indeedCompany' })
  assert.deepEqual(judgeBuiltin('mcp__my-indeed__get_company_data', {}, ws, base), { decision: 'ask' })
  assert.deepEqual(judgeBuiltin('mcp__my-indeed__search_jobs', {}, ws, base), { decision: 'allow' })
})

// ---- a real stdio server ----

test('stdio: initialize, list, call; only that server\'s secret reaches it, provider keys do not; output is redacted', async () => {
  process.env['OPENAI_API_KEY'] = 'sk-should-not-leak'
  process.env['ANTHROPIC_API_KEY'] = 'sk-ant-should-not-leak'
  try {
    const conn = await connectServer(stdioServer({ secretEnv: 'MOCK_SECRET', secret: 'topsecret-value' }), deps, noSignal)
    const tools = await conn.listTools(noSignal)
    assert.deepEqual(tools.map((t) => t.name), ['echo', 'env', 'hang'])
    assert.deepEqual(tools[0]!.schema, { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] })
    assert.deepEqual(await conn.callTool('echo', { text: 'hi' }, noSignal), { output: 'echo: hi', isError: false })
    const seen = await conn.callTool('env', {}, noSignal)
    assert.equal(seen.output.includes('topsecret-value'), false) // redacted if a server echoes it
    assert.match(seen.output, /MOCK_SECRET/)
    assert.match(seen.output, /"secret":"\*\*\*"/)
    assert.doesNotMatch(seen.output, /OPENAI_API_KEY|ANTHROPIC_API_KEY/)
    assert.equal((await conn.callTool('nope', {}, noSignal)).isError, true)
    const pid = (JSON.parse(seen.output) as { pid: number }).pid
    assert.equal(liveMcpProcesses(), 1)
    await conn.close()
    assert.equal(liveMcpProcesses(), 0)
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50))
    assert.equal(alive(pid), false) // no zombie
  } finally {
    delete process.env['OPENAI_API_KEY']
    delete process.env['ANTHROPIC_API_KEY']
  }
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('stdio: aborting a call that never answers returns at once, and closing kills the program', async () => {
  const conn = await connectServer(stdioServer(), deps, noSignal)
  const ac = new AbortController()
  const call = conn.callTool('hang', {}, ac.signal)
  setTimeout(() => ac.abort(), 50)
  await assert.rejects(call, (e: McpError) => e.kind === 'aborted')
  await conn.close()
  assert.equal(liveMcpProcesses(), 0)
})

test('stdio: a program that is missing, or never speaks, fails cleanly and leaves nothing running', async () => {
  await assert.rejects(connectServer(stdioServer({ command: 'definitely-not-a-real-program-xyz', args: [] }), deps, noSignal), (e: McpError) => e instanceof McpError)
  const ac = new AbortController()
  const silent = connectServer(stdioServer({ command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }), deps, ac.signal)
  setTimeout(() => ac.abort(), 100)
  await assert.rejects(silent, (e: McpError) => e.kind === 'aborted')
  assert.equal(liveMcpProcesses(), 0)
})

// ---- a real HTTP server ----

interface Seen {
  auth: string | undefined
  sessions: (string | undefined)[]
  methods: string[]
  deleted: boolean
}

async function httpServer(): Promise<{ url: string; seen: Seen; close: () => Promise<void> }> {
  const seen: Seen = { auth: undefined, sessions: [], methods: [], deleted: false }
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/mcp' }).end()
      return
    }
    if (req.method === 'DELETE') {
      seen.deleted = true
      res.writeHead(200).end()
      return
    }
    let body = ''
    req.on('data', (d: Buffer) => (body += d.toString()))
    req.on('end', () => {
      seen.auth = req.headers['authorization']
      seen.sessions.push(req.headers['mcp-session-id'] as string | undefined)
      const m = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; arguments?: { text?: string } } }
      seen.methods.push(m.method)
      if (m.id === undefined) return void res.writeHead(202).end()
      if (m.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' })
        return void res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'h', version: '1' } } }))
      }
      if (m.method === 'tools/list') {
        // Server-sent events: a notification first, then the answer.
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: {} })}\n\n`)
        return void res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'web_search', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }] } })}\n\n`)
      }
      if (m.method === 'tools/call') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return void res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `results for ${m.params?.arguments?.text ?? ''}` }, { type: 'image', data: 'AAAA' }] } }))
      }
      res.writeHead(500).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) }
}

const httpConfig = (url: string, over: Partial<ResolvedServer> = {}): ResolvedServer => ({ id: 'h1', name: 'web', webSearch: true, transport: 'http', command: null, args: [], url, secretEnv: null, secret: null, ...over })

test('http: initialize, a JSON and an event-stream answer, a call, the Bearer token and the session id, then the session is ended', async () => {
  const srv = await httpServer()
  try {
    const conn = await connectServer(httpConfig(`${srv.url}/mcp`, { secret: 'bearer-token-1' }), deps, noSignal)
    const tools = await conn.listTools(noSignal)
    assert.deepEqual(tools.map((t) => t.name), ['web_search'])
    const r = await conn.callTool('web_search', { text: 'jobs' }, noSignal)
    assert.equal(r.output, 'results for jobs\n[image content left out]')
    assert.equal(srv.seen.auth, 'Bearer bearer-token-1')
    assert.equal(srv.seen.sessions.at(-1), 'sess-1')
    assert.ok(srv.seen.methods.includes('notifications/initialized'))
    await conn.close()
    assert.equal(srv.seen.deleted, true)
  } finally {
    await srv.close()
  }
})

test('http: a redirect is refused, an unreachable server fails cleanly, and an abort stops the wait', async () => {
  const srv = await httpServer()
  try {
    await assert.rejects(connectServer(httpConfig(`${srv.url}/redirect`), deps, noSignal), (e: McpError) => e instanceof McpError)
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(connectServer(httpConfig(`${srv.url}/mcp`), deps, ac.signal), (e: McpError) => e.kind === 'aborted')
  } finally {
    await srv.close()
  }
  await assert.rejects(connectServer(httpConfig('http://127.0.0.1:1/mcp'), deps, noSignal), (e: McpError) => e instanceof McpError)
})

// ---- one run's servers ----

test('manager: tools are namespaced, a failing server is skipped and named, every server is closed', async () => {
  const srv = await httpServer()
  try {
    const mgr = new McpSessionManager([stdioServer({ name: 'local', webSearch: false }), httpConfig(`${srv.url}/mcp`), stdioServer({ name: 'broken', command: 'definitely-not-a-real-program-xyz', args: [] })], (s, signal) => connectServer(s, deps, signal))
    const started = await mgr.start(noSignal)
    assert.deepEqual(started.failed, ['broken'])
    assert.deepEqual(started.tools.map((t) => t.name).sort(), ['mcp__local__echo', 'mcp__local__env', 'mcp__local__hang', 'mcp__web__web_search'])
    assert.match(started.tools.find((t) => t.name === 'mcp__local__echo')!.description, /^\[local\]/)
    assert.deepEqual(mgr.servers(), { local: { webSearch: false }, web: { webSearch: true } })
    assert.equal(mgr.kindOf('mcp__web__web_search'), 'web')
    assert.equal(mgr.kindOf('mcp__local__echo'), 'other')
    assert.equal(mgr.owns('Read'), false)
    assert.equal((await mgr.call('mcp__local__echo', { text: 'x' }, noSignal)).output, 'echo: x')
    assert.equal((await mgr.call('mcp__ghost__x', {}, noSignal)).isError, true)
    assert.equal(liveMcpProcesses(), 1)
    await mgr.close()
    await mgr.close() // twice is safe
    assert.equal(liveMcpProcesses(), 0)
    assert.equal(srv.seen.deleted, true)
  } finally {
    await srv.close()
  }
})

// ---- the run loop with a server's tool ----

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
const use = (name: string, input: Record<string, unknown>, id = 'c1'): Completion => ({ text: '', calls: [{ id, name, input }], usage: { input: 1, output: 1 } })

function runWith(adapter: Adapter, servers: ResolvedServer[], over: Partial<BuiltinOptions> = {}) {
  const w = fresh()
  mkdirSync(path.join(w, '.claude', 'commands'), { recursive: true })
  writeFileSync(path.join(w, 'CLAUDE.md'), '# rules')
  writeFileSync(path.join(w, '.claude', 'commands', 'apply.md'), 'go')
  const events: RunEvent[] = []
  const sessions: SessionStore = { load: () => null, save: () => undefined }
  const mgr = new McpSessionManager(servers, (s, signal) => connectServer(s, deps, signal))
  const run = new ApiKeyRun({
    workspace: w,
    appName: 'Shortlist',
    adapter,
    model: 'm',
    options: { acceptEdits: true, allowWeb: false, autoApprove: false, command: 'apply', ...over },
    emit: (e) => events.push(e),
    sessions,
    mcp: mgr,
    sleep: async () => undefined
  })
  const until = async (pred: (e: RunEvent) => boolean): Promise<RunEvent> => {
    for (let i = 0; i < 600; i++) {
      const e = events.find(pred)
      if (e) return e
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error('timed out waiting for an event')
  }
  return { run, events, until }
}

test('run: an MCP tool is offered to the model, asks first (with its arguments), runs on Allow, and the servers close when the run ends', async () => {
  const a = scripted([use('mcp__local__echo', { text: 'hello' }), say('done')])
  const d = runWith(a, [stdioServer({ name: 'local' })])
  d.run.start('/apply x')
  const ask = (await d.until((e) => e.type === 'permission')) as Extract<RunEvent, { type: 'permission' }>
  assert.equal(ask.ask.tool, 'mcp__local__echo')
  assert.equal(ask.ask.kind, 'other')
  assert.equal(ask.ask.detail, 'local › echo {"text":"hello"}')
  assert.equal(liveMcpProcesses(), 1) // started for this run only
  assert.equal(d.run.answer(ask.ask.requestId, true), true)
  await d.until((e) => e.type === 'finished')
  assert.ok(a.requests[0]!.tools.some((t) => t.name === 'mcp__local__echo'))
  assert.match(a.requests[0]!.system, /mcp__local__echo/)
  const toolMsg = a.requests[1]!.messages.at(-1)!
  assert.deepEqual(toolMsg, { role: 'tool', results: [{ id: 'c1', name: 'mcp__local__echo', output: 'echo: hello', isError: false }] })
  for (let i = 0; i < 100 && liveMcpProcesses() > 0; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(liveMcpProcesses(), 0)
})

test('run: Deny keeps the tool from running, a search server shows as a web lookup, and with web lookups allowed it goes ahead without a card', async () => {
  const srv = await httpServer()
  try {
    const denied = runWith(scripted([use('mcp__web__web_search', { text: 'q' }), say('ok')]), [httpConfig(`${srv.url}/mcp`)])
    denied.run.start('/apply x')
    const ask = (await denied.until((e) => e.type === 'permission')) as Extract<RunEvent, { type: 'permission' }>
    assert.equal(ask.ask.kind, 'web')
    denied.run.answer(ask.ask.requestId, false)
    await denied.until((e) => e.type === 'finished')
    assert.equal(srv.seen.methods.includes('tools/call'), false)

    const open = runWith(scripted([use('mcp__web__web_search', { text: 'q' }), say('ok')]), [httpConfig(`${srv.url}/mcp`)], { allowWeb: true })
    open.run.start('/apply x')
    await open.until((e) => e.type === 'finished')
    assert.equal(open.events.some((e) => e.type === 'permission'), false)
    assert.equal(srv.seen.methods.includes('tools/call'), true)
  } finally {
    await srv.close()
  }
})

test('run: a server that cannot start is reported and skipped; cancelling closes the program', async () => {
  const a = scripted([say('fine')])
  const d = runWith(a, [stdioServer({ name: 'broken', command: 'definitely-not-a-real-program-xyz', args: [] })])
  d.run.start('/apply x')
  await d.until((e) => e.type === 'finished')
  assert.ok(d.events.some((e) => e.type === 'denied' && e.reason === 'mcpUnavailable' && e.detail === 'broken'))
  assert.equal(a.requests[0]!.tools.some((t) => t.name.startsWith('mcp__')), false)

  const hang = runWith(scripted([use('mcp__local__hang', {}), say('x')]), [stdioServer({ name: 'local' })], { autoApprove: true })
  hang.run.start('/apply x')
  for (let i = 0; i < 200 && liveMcpProcesses() === 0; i++) await new Promise((r) => setTimeout(r, 20))
  await new Promise((r) => setTimeout(r, 200))
  hang.run.cancel()
  await hang.until((e) => e.type === 'failed')
  for (let i = 0; i < 100 && liveMcpProcesses() > 0; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(liveMcpProcesses(), 0)
})

test('run: a tool the model invents for a server that is not connected is never run', async () => {
  const a = scripted([use('mcp__ghost__x', {}), say('ok')])
  const d = runWith(a, [])
  d.run.start('/apply x')
  await d.until((e) => e.type === 'finished')
  const toolMsg = a.requests[1]!.messages.at(-1)! as { results: { output: string; isError: boolean }[] }
  assert.equal(toolMsg.results[0]!.isError, true)
  assert.match(toolMsg.results[0]!.output, /Unknown tool/)
})
