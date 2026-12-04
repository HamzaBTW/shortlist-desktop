import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  addSpend,
  isKeyFor,
  isProviderId,
  NO_KEY,
  PROVIDER_META,
  PROVIDERS,
  type KeyInfo,
  type ProviderId,
  type ProviderState
} from '../../shared/api-key.ts'

// Where the API keys live: one file in the app's data folder, one encrypted entry per provider.
// The encryption is the system's own (Electron safeStorage: DPAPI, Keychain, the Linux keyring),
// handed in as `Crypto` so this file can be tested without Electron. A key is decrypted only in
// the main process, right before a run, and never goes to the screens. Linux without a keyring
// would keep it close to plain text, so saving is refused there.

export interface Crypto {
  /** 'ok' when the system keeps secrets encrypted; 'weak' otherwise (saving is refused). */
  storage(): KeyInfo['storage']
  encrypt(plain: string): string
  decrypt(b64: string): string
}

interface Entry {
  /** safeStorage-encrypted key, base64. Absent for a custom address on this computer without a key. */
  enc?: string
  last4: string
  addedAt: string
  spentUsd: number
  model: string | null
  baseUrl: string | null
}

interface FileShape {
  version: 2
  active: ProviderId
  providers: Partial<Record<ProviderId, Entry>>
}

export interface KeyForRun {
  provider: ProviderId
  /** '' only for a custom address on this computer. */
  key: string
  model: string
  baseUrl: string | null
}

const FILE = 'api-keys.json'
const LEGACY = 'api-key.json'

export class KeyVault {
  private readonly dir: string
  private readonly crypto: Crypto

  constructor(dir: string, crypto: Crypto) {
    this.dir = dir
    this.crypto = crypto
    this.migrate()
  }

  private file(): string {
    return path.join(this.dir, FILE)
  }

  private load(): FileShape {
    try {
      const raw = JSON.parse(readFileSync(this.file(), 'utf8')) as Partial<FileShape>
      const providers: FileShape['providers'] = {}
      for (const p of PROVIDERS) {
        const e = (raw.providers as Record<string, Partial<Entry>> | undefined)?.[p]
        if (!e || typeof e.last4 !== 'string' || typeof e.addedAt !== 'string') continue
        if (e.enc !== undefined && typeof e.enc !== 'string') continue
        providers[p] = {
          ...(e.enc ? { enc: e.enc } : {}),
          last4: e.last4,
          addedAt: e.addedAt,
          spentUsd: typeof e.spentUsd === 'number' ? addSpend(0, e.spentUsd) : 0,
          model: typeof e.model === 'string' && e.model.length > 0 && e.model.length <= 200 ? e.model : null,
          baseUrl: typeof e.baseUrl === 'string' ? e.baseUrl : null
        }
      }
      return { version: 2, active: isProviderId(raw.active) ? raw.active : 'anthropic', providers }
    } catch {
      return { version: 2, active: 'anthropic', providers: {} }
    }
  }

  private write(data: FileShape): void {
    const tmp = `${this.file()}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file())
  }

  /** The earlier single-key file becomes the 'anthropic' entry; key and spending carry over. */
  private migrate(): void {
    const legacy = path.join(this.dir, LEGACY)
    if (existsSync(this.file()) || !existsSync(legacy)) return
    try {
      const raw = JSON.parse(readFileSync(legacy, 'utf8')) as { enc?: unknown; last4?: unknown; addedAt?: unknown; spentUsd?: unknown }
      if (typeof raw.enc !== 'string' || typeof raw.last4 !== 'string' || typeof raw.addedAt !== 'string') return
      this.write({
        version: 2,
        active: 'anthropic',
        providers: {
          anthropic: {
            enc: raw.enc,
            last4: raw.last4,
            addedAt: raw.addedAt,
            spentUsd: typeof raw.spentUsd === 'number' ? addSpend(0, raw.spentUsd) : 0,
            model: null,
            baseUrl: null
          }
        }
      })
      // Only after the new file reads back with the same key entry is the old one removed.
      if (this.load().providers.anthropic?.enc === raw.enc) rmSync(legacy, { force: true })
    } catch {
      // A damaged old file is left alone; nothing is lost.
    }
  }

  private state(p: ProviderId, e: Entry | undefined): ProviderState {
    const model = e?.model ?? PROVIDER_META[p].defaultModel
    const hasKey = e?.enc !== undefined
    const localNoKey = p === 'custom' && e !== undefined && !hasKey
    return {
      provider: p,
      saved: e !== undefined,
      last4: hasKey ? e!.last4 : null,
      addedAt: e?.addedAt ?? null,
      spentUsd: e?.spentUsd ?? 0,
      model: e?.model ?? null,
      baseUrl: e?.baseUrl ?? null,
      ready: e !== undefined && model !== null && (p !== 'custom' || e.baseUrl !== null) && (hasKey ? this.crypto.storage() === 'ok' : localNoKey)
    }
  }

  states(): ProviderState[] {
    const data = this.load()
    return PROVIDERS.map((p) => this.state(p, data.providers[p]))
  }

  activeProvider(): ProviderId {
    return this.load().active
  }

  /** What the screens see: the active provider, plus every provider's own state. */
  info(): KeyInfo {
    const data = this.load()
    const st = this.crypto.storage()
    const states = PROVIDERS.map((p) => this.state(p, data.providers[p]))
    const act = states.find((s) => s.provider === data.active)!
    return {
      ...NO_KEY,
      saved: act.saved,
      last4: act.last4,
      addedAt: act.addedAt,
      spentUsd: act.spentUsd,
      storage: st,
      provider: data.active,
      model: act.model ?? PROVIDER_META[data.active].defaultModel,
      baseUrl: act.baseUrl,
      providers: states
    }
  }

  /** Saves (or replaces) one provider's key, and makes it the active provider. */
  put(provider: ProviderId, key: string, extra: { model?: string | null; baseUrl?: string | null } = {}): boolean {
    const data = this.load()
    const noKey = key === ''
    if (noKey) {
      if (provider !== 'custom') return false
    } else {
      if (this.crypto.storage() !== 'ok' || !isKeyFor(provider, key)) return false
    }
    const old = data.providers[provider]
    let enc: string | undefined
    if (!noKey) {
      try {
        enc = this.crypto.encrypt(key)
      } catch {
        return false
      }
    }
    data.providers[provider] = {
      ...(enc ? { enc } : {}),
      last4: noKey ? '' : key.slice(-4),
      addedAt: new Date().toISOString().slice(0, 10),
      spentUsd: old?.enc !== undefined && !noKey && old.last4 === key.slice(-4) ? old.spentUsd : 0,
      model: extra.model ?? old?.model ?? null,
      baseUrl: extra.baseUrl ?? old?.baseUrl ?? null
    }
    data.active = provider
    this.write(data)
    return true
  }

  setActive(provider: ProviderId, model?: string | null): boolean {
    const data = this.load()
    const e = data.providers[provider]
    if (!e) return false
    if (typeof model === 'string') {
      if (model.length === 0 || model.length > 200 || /[\s]/.test(model)) return false
      e.model = model
    }
    data.active = provider
    this.write(data)
    return true
  }

  remove(provider: ProviderId): void {
    const data = this.load()
    delete data.providers[provider]
    if (data.active === provider) data.active = PROVIDERS.find((p) => data.providers[p]) ?? 'anthropic'
    if (Object.keys(data.providers).length === 0) {
      rmSync(this.file(), { force: true })
      rmSync(`${this.file()}.tmp`, { force: true })
      rmSync(path.join(this.dir, LEGACY), { force: true })
      return
    }
    this.write(data)
  }

  /** Everything a run needs, for the active provider. Main process only; null when it can't run. */
  readForRun(): KeyForRun | null {
    const data = this.load()
    const p = data.active
    const e = data.providers[p]
    if (!e) return null
    const model = e.model ?? PROVIDER_META[p].defaultModel
    if (!model) return null
    if (p === 'custom' && !e.baseUrl) return null
    let key = ''
    if (e.enc !== undefined) {
      if (this.crypto.storage() !== 'ok') return null
      try {
        key = this.crypto.decrypt(e.enc)
      } catch {
        return null
      }
      if (!isKeyFor(p, key)) return null
    }
    return { provider: p, key, model, baseUrl: e.baseUrl }
  }

  /** The key of one provider (for the free key check and model list). */
  readKey(provider: ProviderId): string | null {
    const e = this.load().providers[provider]
    if (!e?.enc || this.crypto.storage() !== 'ok') return null
    try {
      const key = this.crypto.decrypt(e.enc)
      return isKeyFor(provider, key) ? key : null
    } catch {
      return null
    }
  }

  /** Adds a finished run's reported cost to the active provider's total. */
  recordSpend(cost: unknown): void {
    const data = this.load()
    const e = data.providers[data.active]
    if (!e) return
    const next = addSpend(e.spentUsd, cost)
    if (next !== e.spentUsd) {
      e.spentUsd = next
      this.write(data)
    }
  }
}
