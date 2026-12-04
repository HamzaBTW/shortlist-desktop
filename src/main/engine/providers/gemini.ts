import { asRecord, postJson, type Adapter, type CompleteRequest, type Completion, type FetchFn, type Msg, type ToolCall } from './types.ts'

function toApi(messages: Msg[]): unknown[] {
  const out: unknown[] = []
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', parts: [{ text: m.text }] })
    else if (m.role === 'assistant') {
      // Gemini wants its own parts back untouched (they can carry a thought signature).
      if (Array.isArray(m.raw)) out.push({ role: 'model', parts: m.raw })
      else {
        const parts: unknown[] = []
        if (m.text) parts.push({ text: m.text })
        for (const c of m.calls) parts.push({ functionCall: { name: c.name, args: c.input } })
        out.push({ role: 'model', parts })
      }
    } else out.push({ role: 'user', parts: m.results.map((r) => ({ functionResponse: { name: r.name, response: r.isError ? { error: r.output } : { output: r.output } } })) })
  }
  return out
}

export function geminiAdapter(opts: { key: string; doFetch: FetchFn; base?: string }): Adapter {
  const base = opts.base ?? 'https://generativelanguage.googleapis.com'
  return {
    // Gemini's search tool can't be combined with function tools on every model: not used here.
    native: { webSearch: false },
    async complete(req: CompleteRequest): Promise<Completion> {
      const body: Record<string, unknown> = {
        system_instruction: { parts: [{ text: req.system }] },
        contents: toApi(req.messages)
      }
      if (req.tools.length > 0) body['tools'] = [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.schema })) }]
      const json = await postJson(opts.doFetch, `${base}/v1beta/models/${encodeURIComponent(req.model)}:generateContent`, { 'x-goog-api-key': opts.key }, body, req.signal)
      const cand = asRecord(Array.isArray(json['candidates']) ? json['candidates'][0] : null)
      const parts = (Array.isArray(asRecord(cand['content'])['parts']) ? (asRecord(cand['content'])['parts'] as unknown[]) : []) as unknown[]
      let text = ''
      const calls: ToolCall[] = []
      for (const raw of parts) {
        const p = asRecord(raw)
        if (typeof p['text'] === 'string' && p['thought'] !== true) text += p['text']
        const fc = asRecord(p['functionCall'])
        if (typeof fc['name'] === 'string') calls.push({ id: `call_${calls.length}`, name: fc['name'], input: asRecord(fc['args']) })
      }
      const u = asRecord(json['usageMetadata'])
      return { text, calls, usage: { input: Number(u['promptTokenCount']) || 0, output: Number(u['candidatesTokenCount']) || 0 }, raw: parts }
    }
  }
}
