import { spawn, type ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { launchSpec, mcpOrigin, mcpToolName, usableToolName } from '../../shared/mcp.ts'
import type { FetchFn, ToolSpec } from './providers/types.ts'
import type { ResolvedServer } from './mcp-store.ts'
import { cap, MAX_OUTPUT, scrubbedEnv, type ToolOutcome } from './tools.ts'

// A minimal MCP client (JSON-RPC 2.0), written here so no SDK is bundled. Two transports: a program
// started on this computer (stdio) and Streamable HTTP. It does three things: initialize,
// tools/list and tools/call. Nothing runs until the person added and enabled the server, and every
// child process is closed when the run ends and when the app quits.

export const PROTOCOL_VERSION = '2025-03-26'
const INIT_TIMEOUT_MS = 20_000
const CALL_TIMEOUT_MS = 60_000
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024
const MAX_TOOLS_PER_SERVER = 40
const MAX_TOOLS_TOTAL = 80
const MAX_PAGES = 5

export interface McpTool {
  name: string
  description: string
  schema: Record<string, unknown>
}

/** One line of JSON-RPC at a time, over whatever carries it. */
interface Transport {
  request(method: string, params: Record<string, unknown>, signal: AbortSignal, timeoutMs: number): Promise<unknown>
  notify(method: string, params?: Record<string, unknown>): void
  close(): Promise<void>
}

export class McpError extends Error {
  readonly kind: 'start' | 'timeout' | 'protocol' | 'aborted'
  constructor(kind: McpError['kind'], message: string) {
    super(message)
    this.kind = kind
  }
}

// ---- stdio ----

const live = new Set<ChildProcess>()

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return
  try {
    if (process.platform === 'win32') {
      // cmd.exe -> npx -> node: the whole tree, or the grandchildren outlive the app.
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  } catch {
    // Already gone.
  }
}

/** Kills every server program still running. Called when the app quits. */
export function killAllMcp(): void {
  for (const c of live) killTree(c)
  live.clear()
}

export function liveMcpProcesses(): number {
  return live.size
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  done: () => void
}

class StdioTransport implements Transport {
  private child: ChildProcess | null = null
  private buffer = ''
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private closed = false
  private readonly server: ResolvedServer

  constructor(server: ResolvedServer) {
    this.server = server
  }

  start(): void {
    const s = this.server
    const launch = launchSpec(s.command ?? '', s.args, process.platform)
    if (!launch) throw new McpError('start', 'The command or one of its arguments uses characters that are not allowed.')
    // The person's own environment minus anything that looks like a credential, plus this server's
    // one explicit variable: model-provider keys never reach a server program.
    const env = scrubbedEnv()
    if (s.secretEnv && s.secret) env[s.secretEnv] = s.secret
    const child = spawn(launch.file, launch.args, { shell: false, env, cwd: tmpdir(), windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    live.add(child)
    child.stderr?.on('data', () => undefined)
    child.stdin?.on('error', () => undefined)
    child.stdout?.on('data', (d: Buffer) => this.take(d.toString('utf8')))
    child.on('error', () => this.fail(new McpError('start', 'The program could not be started.')))
    child.on('close', () => {
      live.delete(child)
      this.fail(new McpError('protocol', 'The program stopped.'))
    })
  }

  private fail(e: Error): void {
    for (const [id, p] of this.pending) {
      this.pending.delete(id)
      p.done()
      p.reject(e)
    }
  }

  private take(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > MAX_MESSAGE_BYTES * 2) {
      this.buffer = ''
      this.fail(new McpError('protocol', 'The server sent too much data.'))
      if (this.child) killTree(this.child)
      return
    }
    let at: number
    while ((at = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, at).trim()
      this.buffer = this.buffer.slice(at + 1)
      if (line) this.message(line)
    }
  }

  private message(line: string): void {
    let m: Record<string, unknown>
    try {
      m = JSON.parse(line) as Record<string, unknown>
    } catch {
      return // Not a JSON line (a server may print a banner): ignored.
    }
    if (typeof m['method'] === 'string' && m['id'] !== undefined) {
      // A request from the server. We offer nothing, except ping.
      this.send(m['method'] === 'ping' ? { jsonrpc: '2.0', id: m['id'], result: {} } : { jsonrpc: '2.0', id: m['id'], error: { code: -32601, message: 'Not supported' } })
      return
    }
    const id = typeof m['id'] === 'number' ? m['id'] : null
    const p = id === null ? undefined : this.pending.get(id)
    if (id === null || !p) return
    this.pending.delete(id)
    p.done()
    if (m['error'] && typeof m['error'] === 'object') p.reject(new McpError('protocol', String((m['error'] as Record<string, unknown>)['message'] ?? 'The server returned an error.').slice(0, 300)))
    else p.resolve(m['result'])
  }

  private send(obj: unknown): void {
    if (this.closed || !this.child?.stdin?.writable) return
    this.child.stdin.write(`${JSON.stringify(obj)}\n`)
  }

  request(method: string, params: Record<string, unknown>, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new McpError('aborted', 'closed'))
      if (signal.aborted) return reject(new McpError('aborted', 'aborted'))
      const id = this.nextId++
      const onAbort = (): void => {
        if (this.pending.delete(id)) {
          done()
          reject(new McpError('aborted', 'aborted'))
        }
      }
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          done()
          reject(new McpError('timeout', 'The server did not answer in time.'))
        }
      }, timeoutMs)
      const done = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, { resolve, reject, done })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.fail(new McpError('aborted', 'closed'))
    const child = this.child
    if (!child) return
    try {
      child.stdin?.end()
    } catch {
      // Already closed.
    }
    // A well-behaved server leaves when its input ends; the rest are killed, whole tree.
    if (child.exitCode === null) await new Promise<void>((r) => setTimeout(r, 150))
    killTree(child)
    live.delete(child)
  }
}

// ---- Streamable HTTP ----

class HttpTransport implements Transport {
  private nextId = 1
  private sessionId: string | null = null
  private readonly url: string
  private readonly secret: string | null
  private readonly doFetch: FetchFn

  constructor(url: string, secret: string | null, doFetch: FetchFn) {
    this.url = url
    this.secret = secret
    this.doFetch = doFetch
  }

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL_VERSION,
      ...(this.secret ? { authorization: `Bearer ${this.secret}` } : {}),
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {})
    }
  }

  async request(method: string, params: Record<string, unknown>, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++
    const sig = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    let res: Response
    try {
      res = await this.doFetch(this.url, { method: 'POST', headers: this.headers(), body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: sig })
    } catch {
      throw signal.aborted ? new McpError('aborted', 'aborted') : sig.aborted ? new McpError('timeout', 'The server did not answer in time.') : new McpError('start', 'The server could not be reached.')
    }
    try {
      const sid = res.headers.get('mcp-session-id')
      if (sid && /^[\x21-\x7e]{1,200}$/.test(sid)) this.sessionId = sid
      if (!res.ok) throw new McpError('protocol', `The server answered ${res.status}.`)
      const type = res.headers.get('content-type') ?? ''
      const reply = type.includes('text/event-stream') ? await readSse(res, id) : pick(JSON.parse(await readCapped(res)), id)
      if (!reply) throw new McpError('protocol', 'The server sent no answer.')
      if (reply['error'] && typeof reply['error'] === 'object') throw new McpError('protocol', String((reply['error'] as Record<string, unknown>)['message'] ?? 'The server returned an error.').slice(0, 300))
      return reply['result']
    } catch (e) {
      if (e instanceof McpError) throw e
      throw signal.aborted ? new McpError('aborted', 'aborted') : sig.aborted ? new McpError('timeout', 'The server did not answer in time.') : new McpError('protocol', 'The server sent something unreadable.')
    }
  }

  notify(method: string, params?: Record<string, unknown>): void {
    void this.doFetch(this.url, { method: 'POST', headers: this.headers(), body: JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }), signal: AbortSignal.timeout(10_000) })
      .then((r) => r.body?.cancel())
      .catch(() => undefined)
  }

  async close(): Promise<void> {
    if (!this.sessionId) return
    const sid = this.sessionId
    this.sessionId = null
    try {
      await this.doFetch(this.url, { method: 'DELETE', headers: { ...this.headers(), 'mcp-session-id': sid }, signal: AbortSignal.timeout(2_000) }).then((r) => r.body?.cancel())
    } catch {
      // The session ends on the server's side anyway.
    }
  }
}

function pick(body: unknown, id: number): Record<string, unknown> | null {
  const list = Array.isArray(body) ? body : [body]
  for (const m of list) if (m && typeof m === 'object' && (m as Record<string, unknown>)['id'] === id) return m as Record<string, unknown>
  return null
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_MESSAGE_BYTES) {
      void reader.cancel()
      throw new McpError('protocol', 'The server sent too much data.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Reads server-sent events until the answer to request `id` arrives, then stops reading. */
async function readSse(res: Response, id: number): Promise<Record<string, unknown> | null> {
  const reader = res.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (value) text += decoder.decode(value, { stream: !done })
    if (text.length > MAX_MESSAGE_BYTES) {
      void reader.cancel()
      throw new McpError('protocol', 'The server sent too much data.')
    }
    text = text.replace(/\r\n/g, '\n')
    let at: number
    while ((at = text.indexOf('\n\n')) >= 0) {
      const event = text.slice(0, at)
      text = text.slice(at + 2)
      const data = event
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n')
      if (!data) continue
      try {
        const m = pick(JSON.parse(data), id)
        if (m) {
          void reader.cancel()
          return m
        }
      } catch {
        // Not JSON: skipped.
      }
    }
    if (done) return null
  }
}

// ---- The client ----

/** Keeps the parts of a JSON schema every provider accepts. */
export function simplifySchema(s: unknown, depth = 0): Record<string, unknown> {
  const empty = { type: 'object', properties: {} }
  if (!s || typeof s !== 'object' || Array.isArray(s) || depth > 6) return depth === 0 ? empty : { type: 'string' }
  const o = s as Record<string, unknown>
  const out: Record<string, unknown> = {}
  const t = Array.isArray(o['type']) ? (o['type'] as unknown[]).find((x) => x !== 'null') : o['type']
  out['type'] = typeof t === 'string' ? t : o['properties'] ? 'object' : 'string'
  if (typeof o['description'] === 'string') out['description'] = o['description'].slice(0, 400)
  if (Array.isArray(o['enum'])) out['enum'] = (o['enum'] as unknown[]).filter((x) => typeof x === 'string' || typeof x === 'number').slice(0, 50)
  if (out['type'] === 'object') {
    const props: Record<string, unknown> = {}
    if (o['properties'] && typeof o['properties'] === 'object') for (const [k, v] of Object.entries(o['properties'] as Record<string, unknown>).slice(0, 40)) props[k] = simplifySchema(v, depth + 1)
    out['properties'] = props
    if (Array.isArray(o['required'])) out['required'] = (o['required'] as unknown[]).filter((r): r is string => typeof r === 'string' && r in props)
  }
  if (out['type'] === 'array') out['items'] = simplifySchema(o['items'], depth + 1)
  return out
}

function replace(text: string, secret: string | null): string {
  return secret && secret.length >= 4 ? text.split(secret).join('***') : text
}

/** The text of a tools/call result: text parts as they are, anything else named and left out. */
export function resultText(result: unknown): ToolOutcome {
  const r = (result ?? {}) as Record<string, unknown>
  const parts = Array.isArray(r['content']) ? (r['content'] as Record<string, unknown>[]) : []
  const text = parts.map((p) => (p['type'] === 'text' && typeof p['text'] === 'string' ? p['text'] : `[${String(p['type'] ?? 'data')} content left out]`)).join('\n')
  const out = text || (r['structuredContent'] ? JSON.stringify(r['structuredContent']) : '')
  return { output: cap(out || '(no output)', MAX_OUTPUT), isError: r['isError'] === true }
}

export interface McpConn {
  listTools(signal: AbortSignal): Promise<McpTool[]>
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome>
  close(): Promise<void>
}

export interface ConnectDeps {
  appName: string
  /** A fetch pinned to one origin (the app's locked session). */
  fetchFor: (origin: string) => FetchFn
}

class Client implements McpConn {
  private readonly t: Transport
  private readonly secret: string | null

  constructor(t: Transport, secret: string | null) {
    this.t = t
    this.secret = secret
  }

  async init(signal: AbortSignal, appName: string): Promise<void> {
    await this.t.request('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: appName, version: '1' } }, signal, INIT_TIMEOUT_MS)
    this.t.notify('notifications/initialized')
  }

  async listTools(signal: AbortSignal): Promise<McpTool[]> {
    const tools: McpTool[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = (await this.t.request('tools/list', cursor ? { cursor } : {}, signal, INIT_TIMEOUT_MS)) as { tools?: unknown; nextCursor?: unknown } | undefined
      for (const x of Array.isArray(r?.tools) ? (r!.tools as Record<string, unknown>[]) : []) {
        if (typeof x['name'] !== 'string') continue
        tools.push({ name: x['name'], description: typeof x['description'] === 'string' ? x['description'].slice(0, 600) : '', schema: simplifySchema(x['inputSchema']) })
      }
      cursor = typeof r?.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined
      if (!cursor || tools.length >= MAX_TOOLS_PER_SERVER) break
    }
    return tools.slice(0, MAX_TOOLS_PER_SERVER)
  }

  async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    const r = resultText(await this.t.request('tools/call', { name, arguments: args }, signal, CALL_TIMEOUT_MS))
    return { output: replace(r.output, this.secret), isError: r.isError }
  }

  close(): Promise<void> {
    return this.t.close()
  }
}

/** Starts one server and completes the handshake. The caller closes it. */
export async function connectServer(server: ResolvedServer, deps: ConnectDeps, signal: AbortSignal): Promise<McpConn> {
  let transport: Transport
  if (server.transport === 'stdio') {
    const t = new StdioTransport(server)
    t.start()
    transport = t
  } else {
    const origin = server.url ? mcpOrigin(server.url) : null
    if (!server.url || !origin) throw new McpError('start', 'The address is not usable.')
    transport = new HttpTransport(server.url, server.secret, deps.fetchFor(origin))
  }
  const client = new Client(transport, server.secret)
  try {
    await client.init(signal, deps.appName)
  } catch (e) {
    await client.close()
    throw e
  }
  return client
}

// ---- One run's servers ----

export interface McpStart {
  tools: ToolSpec[]
  /** Servers that could not be started: named, so the person can see why a tool is missing. */
  failed: string[]
}

/** What ApiKeyRun needs from the servers, so tests can stand in for it. */
export interface McpHost {
  start(signal: AbortSignal): Promise<McpStart>
  owns(toolName: string): boolean
  /** 'web' for a search server (follows the web-lookup setting), else 'other'. */
  kindOf(toolName: string): 'web' | 'other'
  /** Which connected servers are web-search ones, for the policy. */
  servers(): Record<string, { webSearch: boolean }>
  call(toolName: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome>
  close(): Promise<void>
}

interface Known {
  server: string
  tool: string
  webSearch: boolean
}

export class McpSessionManager implements McpHost {
  private readonly list: ResolvedServer[]
  private readonly connect: (s: ResolvedServer, signal: AbortSignal) => Promise<McpConn>
  private readonly conns = new Map<string, McpConn>()
  private readonly known = new Map<string, Known>()
  private readonly connected = new Map<string, { webSearch: boolean }>()
  private closed = false

  constructor(list: ResolvedServer[], connect: (s: ResolvedServer, signal: AbortSignal) => Promise<McpConn>) {
    this.list = list
    this.connect = connect
  }

  /** Starts every enabled server (once, at the start of a run). One that fails is skipped. */
  async start(signal: AbortSignal): Promise<McpStart> {
    const failed: string[] = []
    const tools: ToolSpec[] = []
    const results = await Promise.all(
      this.list.map(async (s) => {
        let conn: McpConn | null = null
        try {
          conn = await this.connect(s, signal)
          const found = await conn.listTools(signal)
          return { s, conn, found }
        } catch {
          await conn?.close().catch(() => undefined)
          return { s, conn: null, found: [] as McpTool[] }
        }
      })
    )
    for (const { s, conn, found } of results) {
      if (!conn) {
        failed.push(s.name)
        continue
      }
      if (this.closed) {
        await conn.close()
        continue
      }
      this.conns.set(s.name, conn)
      this.connected.set(s.name, { webSearch: s.webSearch })
      for (const t of found) {
        const name = mcpToolName(s.name, t.name)
        if (!usableToolName(s.name, t.name) || this.known.has(name) || tools.length >= MAX_TOOLS_TOTAL) continue
        this.known.set(name, { server: s.name, tool: t.name, webSearch: s.webSearch })
        tools.push({ name, description: `[${s.name}] ${t.description || t.name}`.slice(0, 700), schema: t.schema })
      }
    }
    return { tools, failed }
  }

  owns(toolName: string): boolean {
    return this.known.has(toolName)
  }

  kindOf(toolName: string): 'web' | 'other' {
    return this.known.get(toolName)?.webSearch ? 'web' : 'other'
  }

  servers(): Record<string, { webSearch: boolean }> {
    return Object.fromEntries(this.connected)
  }

  async call(toolName: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    const k = this.known.get(toolName)
    const conn = k ? this.conns.get(k.server) : undefined
    if (!k || !conn) return { output: `Unknown tool ${toolName}.`, isError: true }
    try {
      return await conn.callTool(k.tool, input, signal)
    } catch (e) {
      if (signal.aborted) throw e
      const why = e instanceof McpError ? e.message : 'The tool failed.'
      return { output: `The tool server "${k.server}" could not do that: ${why}`, isError: true }
    }
  }

  /** Closes every server of this run, whatever state it is in. Safe to call twice. */
  async close(): Promise<void> {
    this.closed = true
    const all = [...this.conns.values()]
    this.conns.clear()
    await Promise.all(all.map((c) => c.close().catch(() => undefined)))
  }
}
