import Anthropic from '@anthropic-ai/sdk'
import { asRecord, kindForStatus, ProviderError, type Adapter, type CompleteRequest, type Completion, type FetchFn, type Msg, type ToolCall } from './types.ts'

const MAX_TOKENS = 8192

function toApi(messages: Msg[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'user') return { role: 'user', content: m.text }
    if (m.role === 'assistant') {
      const content: unknown[] = []
      if (m.text) content.push({ type: 'text', text: m.text })
      for (const c of m.calls) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input })
      return { role: 'assistant', content }
    }
    return {
      role: 'user',
      content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.output, ...(r.isError ? { is_error: true } : {}) }))
    }
  })
}

/** Anthropic's own SDK, with the locked fetch handed in (no retries here: the run loop retries). */
export function anthropicAdapter(key: string, doFetch: FetchFn, baseURL = 'https://api.anthropic.com'): Adapter {
  const client = new Anthropic({ apiKey: key, authToken: null, baseURL, maxRetries: 0, timeout: 120_000, fetch: (url, init) => doFetch(String(url), (init ?? {}) as RequestInit) })
  return {
    native: { webSearch: true },
    async complete(req: CompleteRequest): Promise<Completion> {
      const tools: unknown[] = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema }))
      // Anthropic runs searches itself, inside the same response; the app only gates it.
      if (req.webSearch) tools.push({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 })
      let res: Anthropic.Message
      try {
        res = (await client.messages.create(
          { model: req.model, max_tokens: MAX_TOKENS, system: req.system, messages: toApi(req.messages), tools } as never,
          { signal: req.signal }
        )) as Anthropic.Message
      } catch (e) {
        if (req.signal.aborted) throw new ProviderError('aborted')
        if (e instanceof Anthropic.APIConnectionError) throw new ProviderError('offline')
        if (e instanceof Anthropic.APIError && typeof e.status === 'number') throw new ProviderError(kindForStatus(e.status), e.status)
        throw new ProviderError('unexpected')
      }
      let text = ''
      const calls: ToolCall[] = []
      for (const block of res.content as unknown as Record<string, unknown>[]) {
        if (block['type'] === 'text' && typeof block['text'] === 'string') text += block['text']
        else if (block['type'] === 'tool_use' && typeof block['id'] === 'string' && typeof block['name'] === 'string') {
          calls.push({ id: block['id'], name: block['name'], input: asRecord(block['input']) })
        }
      }
      return { text, calls, usage: { input: res.usage?.input_tokens ?? 0, output: res.usage?.output_tokens ?? 0 } }
    }
  }
}
