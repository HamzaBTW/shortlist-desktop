import { app } from 'electron'
import { APP_NAME } from '../../shared/app-info'
import { mcpOrigin, type McpServerView, type McpTestResult } from '../../shared/mcp'
import { systemCrypto } from './api-key'
import { connectServer, killAllMcp, McpError, McpSessionManager, type McpHost } from './mcp-client'
import { McpStore } from './mcp-store'
import { lockedFetch } from './net'

// The optional MCP servers, wired to the app: the config file in the data folder, the system's
// secret store, and the locked session that pins an http server to its one origin.

let store: McpStore | null = null
function s(): McpStore {
  store ??= new McpStore(app.getPath('userData'), systemCrypto)
  return store
}

export const mcpList = (): McpServerView[] => s().list()
export const mcpAdd = (raw: unknown): ReturnType<McpStore['add']> => s().add(raw)
export const mcpSetEnabled = (id: unknown, enabled: unknown): McpServerView[] => s().setEnabled(id, enabled)
export const mcpRemove = (id: unknown): McpServerView[] => s().remove(id)

const deps = { appName: APP_NAME, fetchFor: lockedFetch }

/** The servers one run uses: only enabled ones, none at all unless the person added some. */
export function mcpHostForRun(): McpHost | undefined {
  const list = s().enabled()
  return list.length > 0 ? new McpSessionManager(list, (srv, signal) => connectServer(srv, deps, signal)) : undefined
}

/** "Test connection": starts the server, lists its tools, closes it. */
export async function mcpTest(id: unknown): Promise<McpTestResult> {
  const server = s().get(id)
  if (!server) return { ok: false, reason: s().list().some((x) => x.id === id) ? 'secret' : 'notFound' }
  if (server.transport === 'http' && (!server.url || !mcpOrigin(server.url))) return { ok: false, reason: 'start' }
  const signal = AbortSignal.timeout(30_000)
  try {
    const conn = await connectServer(server, deps, signal)
    try {
      const tools = await conn.listTools(signal)
      return { ok: true, tools: tools.map((t) => t.name).slice(0, 40) }
    } finally {
      await conn.close()
    }
  } catch (e) {
    return { ok: false, reason: e instanceof McpError && e.kind !== 'aborted' ? e.kind : 'start' }
  }
}

export { killAllMcp }
