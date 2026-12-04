import { asRecord, kindForStatus, type FetchFn } from './providers/types.ts'
import { OPENAI_BASE, OPENROUTER_BASE } from './providers/index.ts'
import type { ProviderId } from '../../shared/api-key.ts'

export type ListResult = { ok: true; models: string[] } | { ok: false; reason: 'invalid' | 'offline' | 'failed' }

const MAX_MODELS = 300

/**
 * Lists a provider's models with the key. It is free (no model runs), so it doubles as the key
 * check: a refused key comes back as 'invalid'.
 */
export async function listModels(provider: ProviderId, key: string, baseUrl: string | null, doFetch: FetchFn, signal?: AbortSignal): Promise<ListResult> {
  let url: string
  const headers: Record<string, string> = {}
  switch (provider) {
    case 'anthropic':
      url = 'https://api.anthropic.com/v1/models?limit=100'
      headers['x-api-key'] = key
      headers['anthropic-version'] = '2023-06-01'
      break
    case 'openai':
      url = `${OPENAI_BASE}/models`
      headers['authorization'] = `Bearer ${key}`
      break
    case 'openrouter':
      url = `${OPENROUTER_BASE}/models`
      headers['authorization'] = `Bearer ${key}`
      break
    case 'gemini':
      url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100'
      headers['x-goog-api-key'] = key
      break
    case 'custom':
      if (!baseUrl) return { ok: false, reason: 'failed' }
      url = `${baseUrl}/models`
      if (key) headers['authorization'] = `Bearer ${key}`
      break
  }
  let res: Response
  try {
    res = await doFetch(url, { method: 'GET', headers, ...(signal ? { signal } : {}) })
  } catch {
    return { ok: false, reason: 'offline' }
  }
  if (!res.ok) return { ok: false, reason: kindForStatus(res.status) === 'auth' ? 'invalid' : 'failed' }
  let json: Record<string, unknown>
  try {
    json = asRecord(await res.json())
  } catch {
    return { ok: false, reason: 'failed' }
  }
  const models: string[] = []
  if (provider === 'gemini') {
    for (const m of Array.isArray(json['models']) ? json['models'] : []) {
      const r = asRecord(m)
      const methods = Array.isArray(r['supportedGenerationMethods']) ? r['supportedGenerationMethods'] : []
      if (typeof r['name'] === 'string' && methods.includes('generateContent')) models.push(r['name'].replace(/^models\//, ''))
    }
  } else {
    for (const m of Array.isArray(json['data']) ? json['data'] : []) {
      const id = asRecord(m)['id']
      if (typeof id === 'string' && id.length <= 200) models.push(id)
    }
  }
  return { ok: true, models: [...new Set(models)].slice(0, MAX_MODELS) }
}
