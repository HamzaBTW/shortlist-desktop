import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MCP_ENV_NAME, MCP_MAX_SERVERS, MCP_NAME, validateServer, type McpProblem, type McpServerView, type McpTransport } from '../../shared/mcp.ts'
import { checkBaseUrl } from '../../shared/api-key.ts'
import type { Crypto } from './vault.ts'

// The MCP servers the person added: userData/mcp-servers.json. Empty until they add one; nothing
// is bundled or started on its own. A server's secret (an API key passed in an environment
// variable, or an http Bearer token) is encrypted with the system's own store (safeStorage, handed
// in as `Crypto`), decrypted only in the main process when the server starts, and never sent to
// the screens: they see `hasSecret` only. Linux without a keyring is refused for secrets.

interface Entry {
  id: string
  name: string
  enabled: boolean
  webSearch: boolean
  transport: McpTransport
  command: string | null
  args: string[]
  url: string | null
  secretEnv: string | null
  /** safeStorage-encrypted, base64. */
  enc?: string
}

interface FileShape {
  version: 1
  servers: Entry[]
}

/** Everything needed to start one server. Main process only. */
export interface ResolvedServer {
  id: string
  name: string
  webSearch: boolean
  transport: McpTransport
  command: string | null
  args: string[]
  url: string | null
  secretEnv: string | null
  /** Decrypted. Never leaves the main process. */
  secret: string | null
}

const FILE = 'mcp-servers.json'

function sane(e: Partial<Entry> | null | undefined): Entry | null {
  if (!e || typeof e.id !== 'string' || typeof e.name !== 'string' || !MCP_NAME.test(e.name) || e.name.includes('__')) return null
  if (e.transport !== 'stdio' && e.transport !== 'http') return null
  const args = Array.isArray(e.args) && e.args.every((a) => typeof a === 'string') ? (e.args as string[]) : []
  if (e.transport === 'stdio' && (typeof e.command !== 'string' || e.command === '')) return null
  if (e.transport === 'http' && (typeof e.url !== 'string' || !checkBaseUrl(e.url).ok)) return null
  if (e.enc !== undefined && typeof e.enc !== 'string') return null
  if (e.secretEnv != null && !MCP_ENV_NAME.test(String(e.secretEnv))) return null
  return {
    id: e.id,
    name: e.name,
    enabled: e.enabled === true,
    webSearch: e.webSearch === true,
    transport: e.transport,
    command: e.transport === 'stdio' ? (e.command as string) : null,
    args: e.transport === 'stdio' ? args : [],
    url: e.transport === 'http' ? (e.url as string) : null,
    secretEnv: e.transport === 'stdio' && typeof e.secretEnv === 'string' ? e.secretEnv : null,
    ...(e.enc ? { enc: e.enc } : {})
  }
}

export class McpStore {
  private readonly dir: string
  private readonly crypto: Crypto

  constructor(dir: string, crypto: Crypto) {
    this.dir = dir
    this.crypto = crypto
  }

  private file(): string {
    return path.join(this.dir, FILE)
  }

  private load(): FileShape {
    try {
      const raw = JSON.parse(readFileSync(this.file(), 'utf8')) as Partial<FileShape>
      const list = Array.isArray(raw.servers) ? raw.servers : []
      const seen = new Set<string>()
      const servers: Entry[] = []
      for (const item of list) {
        const e = sane(item)
        if (!e || seen.has(e.name) || servers.length >= MCP_MAX_SERVERS) continue
        seen.add(e.name)
        servers.push(e)
      }
      return { version: 1, servers }
    } catch {
      return { version: 1, servers: [] }
    }
  }

  private write(data: FileShape): void {
    if (data.servers.length === 0) {
      rmSync(this.file(), { force: true })
      rmSync(`${this.file()}.tmp`, { force: true })
      return
    }
    const tmp = `${this.file()}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file())
  }

  private view(e: Entry): McpServerView {
    return { id: e.id, name: e.name, enabled: e.enabled, webSearch: e.webSearch, transport: e.transport, command: e.command, args: e.args, url: e.url, secretEnv: e.secretEnv, hasSecret: e.enc !== undefined }
  }

  /** What the screens see. */
  list(): McpServerView[] {
    return this.load().servers.map((e) => this.view(e))
  }

  /** Adds a server (disabled unless the request says otherwise). */
  add(raw: unknown): { ok: true; servers: McpServerView[] } | { ok: false; reason: McpProblem } {
    const c = validateServer(raw)
    if (!c.ok) return c
    const data = this.load()
    if (data.servers.length >= MCP_MAX_SERVERS) return { ok: false, reason: 'limit' }
    if (data.servers.some((s) => s.name.toLowerCase() === c.value.name.toLowerCase())) return { ok: false, reason: 'duplicate' }
    let enc: string | undefined
    if (c.value.secret !== null) {
      if (this.crypto.storage() !== 'ok') return { ok: false, reason: 'storage' }
      try {
        enc = this.crypto.encrypt(c.value.secret)
      } catch {
        return { ok: false, reason: 'storage' }
      }
    }
    const v = c.value
    data.servers.push({
      id: randomUUID().slice(0, 8),
      name: v.name,
      enabled: v.enabled,
      webSearch: v.webSearch,
      transport: v.transport,
      command: v.command,
      args: v.args,
      url: v.url,
      secretEnv: v.secretEnv,
      ...(enc ? { enc } : {})
    })
    this.write(data)
    return { ok: true, servers: this.list() }
  }

  setEnabled(id: unknown, enabled: unknown): McpServerView[] {
    const data = this.load()
    const e = data.servers.find((s) => s.id === id)
    if (e && typeof enabled === 'boolean') {
      e.enabled = enabled
      this.write(data)
    }
    return this.list()
  }

  remove(id: unknown): McpServerView[] {
    const data = this.load()
    const next = data.servers.filter((s) => s.id !== id)
    if (next.length !== data.servers.length) this.write({ version: 1, servers: next })
    return this.list()
  }

  private resolve(e: Entry): ResolvedServer | null {
    let secret: string | null = null
    if (e.enc !== undefined) {
      if (this.crypto.storage() !== 'ok') return null
      try {
        secret = this.crypto.decrypt(e.enc)
      } catch {
        return null
      }
    }
    return { id: e.id, name: e.name, webSearch: e.webSearch, transport: e.transport, command: e.command, args: e.args, url: e.url, secretEnv: e.secretEnv, secret }
  }

  /** One server, with its secret decrypted, to start it (the Test button). */
  get(id: unknown): ResolvedServer | null {
    const e = this.load().servers.find((s) => s.id === id)
    return e ? this.resolve(e) : null
  }

  /** The enabled servers a run may start. One whose secret can't be decrypted is left out. */
  enabled(): ResolvedServer[] {
    return this.load()
      .servers.filter((e) => e.enabled)
      .flatMap((e) => {
        const r = this.resolve(e)
        return r ? [r] : []
      })
  }

  exists(): boolean {
    return existsSync(this.file())
  }
}
