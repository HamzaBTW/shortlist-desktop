import { asRecord, parseJsonObject, postJson, type Adapter, type CompleteRequest, type Completion, type FetchFn, type Msg, type ToolCall } from './types.ts'

// OpenAI, OpenRouter and any OpenAI-compatible address (Ollama, LM Studio, ...) speak the same
// chat-completions shape, so one small adapter serves all three.

function toApi(system: string, messages: Msg[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }]
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text })
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.text || null,
        ...(m.calls.length > 0 ? { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {})
      })
    } else for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.output })
  }
  return out
}

export function openAiAdapter(opts: { baseUrl: string; key: string; doFetch: FetchFn; reportsCost?: boolean }): Adapter {
  return {
    // There is no portable web-search switch in chat completions: the local WebFetch tool is used instead.
    native: { webSearch: false },
    async complete(req: CompleteRequest): Promise<Completion> {
      const body: Record<string, unknown> = { model: req.model, messages: toApi(req.system, req.messages) }
      if (req.tools.length > 0) {
        body['tools'] = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }))
      }
      if (opts.reportsCost) body['usage'] = { include: true }
      const headers: Record<string, string> = opts.key ? { authorization: `Bearer ${opts.key}` } : {}
      const json = await postJson(opts.doFetch, `${opts.baseUrl}/chat/completions`, headers, body, req.signal)
      const message = asRecord(asRecord((Array.isArray(json['choices']) ? json['choices'][0] : null) as unknown)['message'])
      const calls: ToolCall[] = []
      for (const [i, raw] of (Array.isArray(message['tool_calls']) ? message['tool_calls'] : []).entries()) {
        const c = asRecord(raw)
        const f = asRecord(c['function'])
        if (typeof f['name'] === 'string') calls.push({ id: typeof c['id'] === 'string' ? c['id'] : `call_${i}`, name: f['name'], input: parseJsonObject(f['arguments']) })
      }
      const usage = asRecord(json['usage'])
      const cost = usage['cost']
      return {
        text: typeof message['content'] === 'string' ? message['content'] : '',
        calls,
        usage: { input: Number(usage['prompt_tokens']) || 0, output: Number(usage['completion_tokens']) || 0 },
        ...(typeof cost === 'number' ? { costUsd: cost } : {})
      }
    }
  }
}
