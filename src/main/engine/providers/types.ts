// What every provider adapter speaks. Kept deliberately small: one request in, one completion out.

export interface ToolSpec {
  name: string
  description: string
  /** JSON schema using only type / properties / required / items / enum / description (every provider accepts that subset). */
  schema: Record<string, unknown>
}

export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
}

export interface ToolResult {
  id: string
  name: string
  output: string
  isError: boolean
}

export type Msg =
  | { role: 'user'; text: string }
  /** `raw` keeps a provider's own parts for replay (Gemini needs them back untouched). */
  | { role: 'assistant'; text: string; calls: ToolCall[]; raw?: unknown }
  | { role: 'tool'; results: ToolResult[] }

export interface Completion {
  text: string
  calls: ToolCall[]
  usage: { input: number; output: number }
  /** Only when the provider reports a price itself (OpenRouter does). */
  costUsd?: number
  raw?: unknown
}

export interface CompleteRequest {
  model: string
  system: string
  messages: Msg[]
  tools: ToolSpec[]
  /** The provider's own web search, if it has one here. Ignored where there is none. */
  webSearch: boolean
  signal: AbortSignal
}

export interface Adapter {
  readonly native: { webSearch: boolean }
  complete(req: CompleteRequest): Promise<Completion>
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>

export type ErrorKind = 'auth' | 'rate' | 'overloaded' | 'badRequest' | 'model' | 'offline' | 'server' | 'aborted' | 'unexpected'

export class ProviderError extends Error {
  readonly kind: ErrorKind
  readonly status: number | null

  constructor(kind: ErrorKind, status: number | null = null, detail = '') {
    super(detail || kind)
    this.kind = kind
    this.status = status
  }
}

/** Only these statuses are worth another try: rate limit, bad gateway, unavailable, overloaded. */
export const RETRY_STATUSES = new Set([429, 502, 503, 529])

export function kindForStatus(status: number): ErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'model'
  if (status === 429) return 'rate'
  if (status === 529 || status === 503 || status === 502) return 'overloaded'
  if (status >= 500) return 'server'
  return 'badRequest'
}

/** A failure in plain English, never the raw response (it can echo the request). */
export function describeError(e: unknown): string {
  const kind = e instanceof ProviderError ? e.kind : 'unexpected'
  switch (kind) {
    case 'auth':
      return 'The provider rejected the key. Check it in Settings › AI engines.'
    case 'rate':
      return 'The provider says you are sending too many requests or are out of quota. Wait a little and continue.'
    case 'overloaded':
      return 'The provider is overloaded right now. Try again in a minute.'
    case 'model':
      return 'The provider does not know that model (or the address is wrong). Pick another model in Settings › AI engines.'
    case 'badRequest':
      return 'The provider refused the request. The chosen model may not support tools; try another model.'
    case 'offline':
      return 'Could not reach the provider. Check your internet connection (or that your local server is running).'
    case 'server':
      return 'The provider had an error on its side. Try again in a minute.'
    case 'aborted':
      return 'Stopped.'
    default:
      return 'Something went wrong talking to the provider.'
  }
}

/** Waits `ms`, ending early (and throwing) when the run is cancelled. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ProviderError('aborted'))
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(t)
      reject(new ProviderError('aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** At most 2 retries (3 tries), 1 s then 2 s, only on RETRY_STATUSES, and cancel ends it at once. */
export async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal, sleep: (ms: number, s: AbortSignal) => Promise<void> = abortableSleep): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      if (signal.aborted) throw new ProviderError('aborted')
      const retryable = e instanceof ProviderError && e.status !== null && RETRY_STATUSES.has(e.status)
      if (!retryable || attempt >= 2) throw e
      await sleep(1000 * 2 ** attempt, signal)
    }
  }
}

/** POSTs JSON and returns the parsed body, mapping every failure to a ProviderError. */
export async function postJson(doFetch: FetchFn, url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
  let res: Response
  try {
    res = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal })
  } catch {
    throw new ProviderError(signal.aborted ? 'aborted' : 'offline')
  }
  if (!res.ok) throw new ProviderError(kindForStatus(res.status), res.status)
  try {
    return (await res.json()) as Record<string, unknown>
  } catch {
    throw new ProviderError('unexpected', res.status)
  }
}

export function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export function parseJsonObject(s: unknown): Record<string, unknown> {
  if (typeof s !== 'string' || s === '') return {}
  try {
    return asRecord(JSON.parse(s))
  } catch {
    return {}
  }
}
