// The "Anthropic API key" engine, as the screens see it. The key itself never comes back to the
// screens: only whether one is saved, its last 4 characters and what it has spent so far.

export const PROVIDERS = ['anthropic', 'openai', 'gemini', 'openrouter', 'custom'] as const
export type ProviderId = (typeof PROVIDERS)[number]

export function isProviderId(raw: unknown): raw is ProviderId {
  return typeof raw === 'string' && (PROVIDERS as readonly string[]).includes(raw)
}

export interface ProviderMeta {
  /** The one host this provider's requests may go to (custom: the address the person typed). */
  host: string | null
  /** Models offered before the live list is fetched; the person can also type any model id. */
  curated: string[]
  /** Used when no model has been chosen (only where a safe default is known). */
  defaultModel: string | null
}

export const PROVIDER_META: Record<ProviderId, ProviderMeta> = {
  anthropic: { host: 'api.anthropic.com', curated: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'], defaultModel: 'claude-sonnet-5-5' },
  openai: { host: 'api.openai.com', curated: ['gpt-4.1', 'gpt-4.1-mini'], defaultModel: 'gpt-4.1' },
  gemini: { host: 'generativelanguage.googleapis.com', curated: ['gemini-2.5-pro', 'gemini-2.5-flash'], defaultModel: 'gemini-2.5-pro' },
  openrouter: { host: 'openrouter.ai', curated: [], defaultModel: null },
  custom: { host: null, curated: [], defaultModel: null }
}

/** The shape each provider's keys have; anything else is refused before any request. */
export function isKeyFor(provider: ProviderId, raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  switch (provider) {
    case 'anthropic':
      return isKeyFormat(raw)
    case 'openai':
      return /^sk-(?!ant-|or-)[A-Za-z0-9_-]{20,300}$/.test(raw)
    case 'openrouter':
      return /^sk-or-[A-Za-z0-9_-]{20,300}$/.test(raw)
    case 'gemini':
      return /^[A-Za-z0-9_-]{20,100}$/.test(raw)
    case 'custom':
      return /^[!-~]{4,300}$/.test(raw)
  }
}

/**
 * The one origin (scheme + host + port) a provider's requests may reach: fixed for the known
 * providers, the typed address's own origin for a custom one. Null when there is none.
 */
export function originFor(provider: ProviderId, baseUrl: string | null): string | null {
  if (provider !== 'custom') return `https://${PROVIDER_META[provider].host}`
  if (!baseUrl) return null
  try {
    return new URL(baseUrl).origin
  } catch {
    return null
  }
}

export type BaseUrlCheck = { ok: true; url: string; local: boolean } | { ok: false; reason: 'format' | 'scheme' | 'credentials' | 'private' }

/**
 * A custom OpenAI-compatible address: https:// anywhere public, or plain http:// only to this
 * computer (localhost, 127.0.0.1, ::1: Ollama, LM Studio). No user:pass, no private-network or
 * link-local numbers. A name that merely resolves to a private address can't be told apart here;
 * the request session refuses redirects either way.
 */
export function checkBaseUrl(raw: unknown): BaseUrlCheck {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 300) return { ok: false, reason: 'format' }
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return { ok: false, reason: 'format' }
  }
  if (u.username || u.password) return { ok: false, reason: 'credentials' }
  if (u.search || u.hash) return { ok: false, reason: 'format' }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1'
  if (u.protocol === 'http:') {
    if (!loopback) return { ok: false, reason: 'scheme' }
  } else if (u.protocol !== 'https:') {
    return { ok: false, reason: 'scheme' }
  }
  if (!loopback && isPrivateHost(host)) return { ok: false, reason: 'private' }
  return { ok: true, url: u.toString().replace(/\/+$/, ''), local: loopback }
}

/** Private, link-local, loopback and unspecified numbers (IPv4 and IPv6) and local-only names. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h)
    if (mapped) return isPrivateHost(mapped[1]!)
    return /^f[cd]/.test(h) || /^fe[89ab]/.test(h)
  }
  // A bare number or hex form such as 2130706433 or 0x7f.1 is an IP in disguise.
  return /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+))*$/.test(h)
}

/** One provider as the screens see it. The key is never in here. */
export interface ProviderState {
  provider: ProviderId
  saved: boolean
  last4: string | null
  addedAt: string | null
  spentUsd: number
  model: string | null
  baseUrl: string | null
  /** A run can start on it: key (or a local address) and a model are set. */
  ready: boolean
}

export interface KeyInfo {
  saved: boolean
  /** Last 4 characters, to tell keys apart. null when none is saved. */
  last4: string | null
  /** When the key was added (ISO date), null when none is saved. */
  addedAt: string | null
  /** What runs on this key have cost since it was added, as reported by each finished run. */
  spentUsd: number
  /** The provider that runs commands, its model and (custom) address. Defaults keep old callers valid. */
  provider?: ProviderId
  model?: string | null
  baseUrl?: string | null
  /** Every provider's own state, for the provider list. */
  providers?: ProviderState[]
  /**
   * 'ok': the system keeps the key encrypted (Windows, macOS, Linux with a keyring).
   * 'weak': Linux without a keyring, where saving would be close to plain text; the app refuses.
   */
  storage: 'ok' | 'weak'
}

export const NO_KEY: KeyInfo = { saved: false, last4: null, addedAt: null, spentUsd: 0, storage: 'ok' }

export type SaveKeyResult =
  /** `models`: the provider's live list, fetched by the check itself, so the picker is filled at once. */
  | { ok: true; info: KeyInfo; models?: string[] }
  | { ok: false; reason: 'format' | 'invalid' | 'offline' | 'storage' | 'failed' | 'baseUrl' | 'model' }

export interface SaveKeyRequest {
  provider: ProviderId
  /** Empty only for a custom address on this computer (Ollama, LM Studio). */
  key: string
  baseUrl?: string
  model?: string
}

export type ModelsResult = { ok: true; models: string[] } | { ok: false; reason: 'noKey' | 'offline' | 'failed' }

/** Anthropic API keys look like `sk-ant-api03-...`; anything else is refused before any request. */
export function isKeyFormat(raw: unknown): raw is string {
  return typeof raw === 'string' && /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(raw)
}

/** A run's reported cost added to the total; anything that is not a sane number is ignored. */
export function addSpend(total: number, cost: unknown): number {
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0 || cost > 1000) return total
  return Math.round((total + cost) * 1_000_000) / 1_000_000
}

/** Whether the engine that runs on Claude Code ("Your Claude Code") is offered at all. */
export const ENGINE_ONE_ENABLED = true

/** The engine that really runs: if engine 1 is switched off, a setting of 'claude-code' means the API-key engine. */
export function effectiveEngine<T extends string>(chosen: T): T | 'api-key' {
  return !ENGINE_ONE_ENABLED && chosen === 'claude-code' ? 'api-key' : chosen
}
