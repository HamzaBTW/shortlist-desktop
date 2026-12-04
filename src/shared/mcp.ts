import { checkBaseUrl } from './api-key.ts'

// Optional MCP servers for the built-in "API key" engine: extra tools (web search, ...) the person
// adds themselves. Nothing is bundled or started unless they add and enable it. This file holds
// only the shapes and the checks, so the main process and the screens agree on them.

export const MCP_MAX_SERVERS = 12
export const MCP_NAME = /^[a-zA-Z0-9_-]{1,40}$/
export const MCP_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const MAX_ARGS = 20
const MAX_ARG_LENGTH = 500
const MAX_COMMAND_LENGTH = 260
const MAX_SECRET_LENGTH = 2000

export type McpTransport = 'stdio' | 'http'

/** A server as the screens see it: never the secret, only whether one is saved. */
export interface McpServerView {
  id: string
  name: string
  enabled: boolean
  /** A web-search server: its calls follow the "ask before looking things up online" setting. */
  webSearch: boolean
  transport: McpTransport
  command: string | null
  args: string[]
  url: string | null
  /** stdio: the variable the secret is passed in (e.g. BRAVE_API_KEY). */
  secretEnv: string | null
  hasSecret: boolean
}

/** What the screens send to add a server. The secret travels one way only. */
export interface McpSaveRequest {
  name: string
  enabled?: boolean
  webSearch?: boolean
  transport: McpTransport
  command?: string
  args?: string[]
  url?: string
  secretEnv?: string
  /** stdio: the value of the variable; http: the Bearer token. */
  secret?: string
}

export type McpProblem = 'name' | 'duplicate' | 'limit' | 'transport' | 'command' | 'args' | 'url' | 'secretEnv' | 'secret' | 'storage' | 'failed'
export type McpSaveResult = { ok: true; servers: McpServerView[] } | { ok: false; reason: McpProblem }
export type McpTestResult = { ok: true; tools: string[] } | { ok: false; reason: 'notFound' | 'disabled' | 'start' | 'timeout' | 'protocol' | 'secret' }

/** Fields after checking, ready to store. */
export interface ValidServer {
  name: string
  enabled: boolean
  webSearch: boolean
  transport: McpTransport
  command: string | null
  args: string[]
  url: string | null
  secretEnv: string | null
  secret: string | null
}

export type ServerCheck = { ok: true; value: ValidServer } | { ok: false; reason: McpProblem }

const isStr = (v: unknown): v is string => typeof v === 'string'

/** Checks one add-a-server request. Pure: nothing is touched, nothing is started. */
export function validateServer(raw: unknown): ServerCheck {
  const r = raw as Partial<McpSaveRequest> | null
  if (!r || typeof r !== 'object') return { ok: false, reason: 'transport' }
  // "__" separates the server from the tool in a tool's name, so a name can't hold it.
  if (!isStr(r.name) || !MCP_NAME.test(r.name) || r.name.includes('__')) return { ok: false, reason: 'name' }
  if (r.transport !== 'stdio' && r.transport !== 'http') return { ok: false, reason: 'transport' }
  const secret = isStr(r.secret) && r.secret.trim() !== '' ? r.secret.trim() : null
  if (secret !== null && (secret.length > MAX_SECRET_LENGTH || /[\r\n\0]/.test(secret))) return { ok: false, reason: 'secret' }

  let command: string | null = null
  let args: string[] = []
  let url: string | null = null
  let secretEnv: string | null = null
  if (r.transport === 'stdio') {
    if (!isStr(r.command) || r.command.trim() === '' || r.command.length > MAX_COMMAND_LENGTH || /[\r\n\0]/.test(r.command)) return { ok: false, reason: 'command' }
    command = r.command.trim()
    const given = r.args ?? []
    if (!Array.isArray(given) || given.length > MAX_ARGS || given.some((a) => !isStr(a) || a.length > MAX_ARG_LENGTH || /[\r\n\0]/.test(a))) return { ok: false, reason: 'args' }
    args = given as string[]
    if (r.secretEnv !== undefined && r.secretEnv !== '') {
      if (!isStr(r.secretEnv) || !MCP_ENV_NAME.test(r.secretEnv)) return { ok: false, reason: 'secretEnv' }
      secretEnv = r.secretEnv
    }
    // A secret needs a variable to travel in, and a variable without a secret means nothing.
    if (secret !== null && secretEnv === null) return { ok: false, reason: 'secretEnv' }
  } else {
    const c = checkBaseUrl(r.url)
    if (!c.ok) return { ok: false, reason: 'url' }
    url = c.url
  }
  return { ok: true, value: { name: r.name, enabled: r.enabled === true, webSearch: r.webSearch === true, transport: r.transport, command, args, url, secretEnv, secret } }
}

/** The one origin an http server may be reached at (pins every request of its session). */
export function mcpOrigin(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/** Splits "-y some-package --flag" into arguments. No quoting and no shell: spaces separate, that is all. */
export function splitArgs(line: string): string[] {
  return line.split(/\s+/).filter((a) => a !== '')
}

// ---- Tool names: mcp__<server>__<tool> ----

export interface McpToolName {
  server: string
  tool: string
}

const TOOL_PART = /^[A-Za-z0-9_-]{1,64}$/

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`
}

/** `mcp__server__tool` -> its parts; null for anything else (including a tool name holding "__"). */
export function parseMcpToolName(name: string): McpToolName | null {
  const parts = name.split('__')
  if (parts.length !== 3 || parts[0] !== 'mcp') return null
  const [, server, tool] = parts as [string, string, string]
  return MCP_NAME.test(server) && TOOL_PART.test(tool) ? { server, tool } : null
}

/** A server's own tool name is usable only if the namespaced name stays within the providers' 64-character limit. */
export function usableToolName(server: string, tool: string): boolean {
  return TOOL_PART.test(tool) && !tool.includes('__') && mcpToolName(server, tool).length <= 64
}

// ---- Quick starts: pre-filled forms, the person adds their own key, command or address ----

export interface McpTemplate {
  id: 'brave' | 'tavily' | 'duckduckgo' | 'custom-stdio' | 'custom-http'
  name: string
  transport: McpTransport
  webSearch: boolean
  command: string
  args: string
  url: string
  secretEnv: string
  needsSecret: boolean
}

export const MCP_TEMPLATES: McpTemplate[] = [
  { id: 'brave', name: 'brave-search', transport: 'stdio', webSearch: true, command: 'npx', args: '-y @modelcontextprotocol/server-brave-search', url: '', secretEnv: 'BRAVE_API_KEY', needsSecret: true },
  { id: 'tavily', name: 'tavily', transport: 'stdio', webSearch: true, command: 'npx', args: '-y tavily-mcp@latest', url: '', secretEnv: 'TAVILY_API_KEY', needsSecret: true },
  { id: 'duckduckgo', name: 'duckduckgo', transport: 'stdio', webSearch: true, command: 'uvx', args: 'duckduckgo-mcp-server', url: '', secretEnv: '', needsSecret: false },
  { id: 'custom-stdio', name: '', transport: 'stdio', webSearch: false, command: '', args: '', url: '', secretEnv: '', needsSecret: false },
  { id: 'custom-http', name: '', transport: 'http', webSearch: false, command: '', args: '', url: '', secretEnv: '', needsSecret: false }
]

// ---- How a program is launched (no shell) ----

export interface Launch {
  file: string
  args: string[]
}

const WIN_SCRIPT_ARG = /^[A-Za-z0-9_@./:=+,~-]+$/

/**
 * What to spawn. Always `shell: false`. On Windows, `npx` and other .cmd scripts can't be started
 * directly, so they go through cmd.exe with every argument limited to plain characters (no
 * spaces, quotes or &|<>^%), which keeps cmd from reading anything as its own syntax.
 */
export function launchSpec(command: string, args: string[], platform: string): Launch | null {
  if (platform !== 'win32') return { file: command, args }
  const base = command.replace(/^.*[\\/]/, '').toLowerCase()
  const script = /\.(cmd|bat)$/.test(base) || ['npx', 'npm', 'pnpm', 'yarn'].includes(base)
  if (!script) return { file: command, args }
  if (!WIN_SCRIPT_ARG.test(command.replace(/\\/g, '/')) || args.some((a) => !WIN_SCRIPT_ARG.test(a))) return null
  return { file: 'cmd.exe', args: ['/d', '/s', '/c', /\.(cmd|bat)$/.test(base) ? command : `${command}.cmd`, ...args] }
}
