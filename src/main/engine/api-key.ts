import { app, safeStorage } from 'electron'
import {
  checkBaseUrl,
  isKeyFor,
  isProviderId,
  originFor,
  type KeyInfo,
  type ModelsResult,
  type ProviderId,
  type SaveKeyRequest,
  type SaveKeyResult
} from '../../shared/api-key'
import { lockedFetch } from './net'
import { listModels } from './provider-check'
import { KeyVault, type Crypto, type KeyForRun } from './vault'

// The "API key" engine's keys, one per provider (Anthropic, OpenAI, Gemini, OpenRouter, or a
// custom OpenAI-compatible address). Encrypted with the system's own store (safeStorage) in
// api-keys.json in the app's data folder; an older single api-key.json is migrated on first use.
// Decrypted only here, in the main process, right before a run; never sent to the screens.

const crypto: Crypto = {
  storage() {
    if (!safeStorage.isEncryptionAvailable()) return 'weak'
    if (process.platform === 'linux') {
      const backend = safeStorage.getSelectedStorageBackend()
      if (backend === 'basic_text' || backend === 'unknown') return 'weak'
    }
    return 'ok'
  },
  encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64'))
}

/** The same system store, for the optional MCP servers' secrets. */
export const systemCrypto: Crypto = crypto

let vault: KeyVault | null = null
function v(): KeyVault {
  vault ??= new KeyVault(app.getPath('userData'), crypto)
  return vault
}

export const keyInfo = (): KeyInfo => v().info()
export const readForRun = (): KeyForRun | null => v().readForRun()
export const recordSpend = (cost: unknown): void => v().recordSpend(cost)

export function removeKey(provider: unknown): KeyInfo {
  if (isProviderId(provider)) v().remove(provider)
  return v().info()
}

/** Makes a saved provider the one that runs commands, optionally with another model. */
export function useProvider(provider: unknown, model: unknown): KeyInfo {
  if (isProviderId(provider)) v().setActive(provider, typeof model === 'string' ? model.trim() : null)
  return v().info()
}

/**
 * Checks the key with the provider's free model list, then saves it encrypted and makes that
 * provider the active one. Requests go through a locked session, host-pinned, no redirects.
 */
export async function saveKey(raw: unknown): Promise<SaveKeyResult> {
  const req = raw as Partial<SaveKeyRequest> | null
  if (!req || !isProviderId(req.provider)) return { ok: false, reason: 'format' }
  const provider = req.provider
  const key = typeof req.key === 'string' ? req.key.trim() : ''
  let baseUrl: string | null = null
  let local = false
  if (provider === 'custom') {
    const c = checkBaseUrl(req.baseUrl)
    if (!c.ok) return { ok: false, reason: 'baseUrl' }
    baseUrl = c.url
    local = c.local
  }
  const noKeyOk = provider === 'custom' && local && key === ''
  if (!noKeyOk && !isKeyFor(provider, key)) return { ok: false, reason: 'format' }
  if (!noKeyOk && crypto.storage() !== 'ok') return { ok: false, reason: 'storage' }
  const model = typeof req.model === 'string' && req.model.trim() ? req.model.trim() : null
  if (model !== null && (model.length > 200 || /\s/.test(model))) return { ok: false, reason: 'model' }

  const origin = originFor(provider, baseUrl)
  if (!origin) return { ok: false, reason: 'baseUrl' }
  const res = await listModels(provider, key, baseUrl, lockedFetch(origin), AbortSignal.timeout(15_000))
  if (!res.ok) {
    if (!app.isPackaged) console.log(`[key check] ${provider} failed: ${res.reason}`)
    return { ok: false, reason: res.reason }
  }
  if (!v().put(provider, key, { model, baseUrl })) return { ok: false, reason: 'failed' }
  return { ok: true, info: v().info(), models: res.models }
}

/** The provider's live model list (needs its saved key), for the picker. */
export async function modelsFor(provider: unknown): Promise<ModelsResult> {
  if (!isProviderId(provider)) return { ok: false, reason: 'failed' }
  const info = v().info().providers?.find((p) => p.provider === provider)
  if (!info?.saved) return { ok: false, reason: 'noKey' }
  const key = v().readKey(provider) ?? ''
  if (provider !== 'custom' && !key) return { ok: false, reason: 'noKey' }
  const origin = originFor(provider, info.baseUrl)
  if (!origin) return { ok: false, reason: 'failed' }
  const res = await listModels(provider, key, info.baseUrl, lockedFetch(origin), AbortSignal.timeout(15_000))
  return res.ok ? { ok: true, models: res.models } : { ok: false, reason: res.reason === 'offline' ? 'offline' : 'failed' }
}

/** For a run: the provider's own origin, to pin its requests. */
export function runOrigin(r: KeyForRun): string | null {
  return originFor(r.provider, r.baseUrl)
}
