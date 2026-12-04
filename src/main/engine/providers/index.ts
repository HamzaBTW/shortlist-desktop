import type { ProviderId } from '../../../shared/api-key.ts'
import { anthropicAdapter } from './anthropic.ts'
import { geminiAdapter } from './gemini.ts'
import { openAiAdapter } from './openai.ts'
import type { Adapter, FetchFn } from './types.ts'

export const OPENAI_BASE = 'https://api.openai.com/v1'
export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1'

export function makeAdapter(provider: ProviderId, key: string, baseUrl: string | null, doFetch: FetchFn): Adapter | null {
  switch (provider) {
    case 'anthropic':
      return anthropicAdapter(key, doFetch)
    case 'openai':
      return openAiAdapter({ baseUrl: OPENAI_BASE, key, doFetch })
    case 'openrouter':
      return openAiAdapter({ baseUrl: OPENROUTER_BASE, key, doFetch, reportsCost: true })
    case 'gemini':
      return geminiAdapter({ key, doFetch })
    case 'custom':
      return baseUrl ? openAiAdapter({ baseUrl, key, doFetch }) : null
  }
}

export type { Adapter, FetchFn } from './types.ts'
