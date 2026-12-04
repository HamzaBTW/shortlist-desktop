// A stand-in for the codex and agy programs, for tests only. It records what it was given
// (arguments, a few environment facts, the prompt's size) in mock-cli-seen.json in its folder.
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
let stdin = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => (stdin += d))
process.stdin.on('end', () => {
  writeFileSync('mock-cli-seen.json', JSON.stringify({ argv, stdin, pid: process.pid, openaiKey: process.env.OPENAI_API_KEY ?? null, geminiKey: process.env.GEMINI_API_KEY ?? null }))
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)
  const uuid = argv.find((a) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a)) ?? randomUUID()
  if (argv.includes('--input-format')) {
    // Antigravity CLI (agy): one NDJSON user message on stdin, step_update events out.
    let text = ''
    try {
      text = JSON.parse(stdin.split('\n')[0]).message.content
    } catch {
      return out({ event: 'result', result: { conversation_id: uuid, status: 'ERROR', error: 'failed to decode stream input' } })
    }
    const step = (u) => out({ event: 'step_update', step_update: { conversation_id: uuid, ...u } })
    out({ event: 'init', conversation_id: uuid, init: { cwd: process.cwd() } })
    if (text.includes('HANG')) return void setInterval(() => {}, 1000)
    step({ step_index: 0, state: 'DONE', step_type: 'user_input' })
    step({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Let me ' })
    step({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'look.' })
    step({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '\n' })
    step({ step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'view_file' })
    step({ step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'view_file' })
    if (text.includes('FAIL')) return out({ event: 'result', result: { conversation_id: uuid, status: 'ERROR', response: '', error: 'quota exceeded' } })
    if (text.includes('DENIED')) return out({ event: 'result', result: { conversation_id: uuid, status: 'SUCCESS', response: '', denied_actions: [{ action: 'command' }] } })
    const reply = `got:${text.slice(0, 20).replace(/\n/g, ' ')}`
    step({ step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: reply })
    return out({ event: 'result', result: { conversation_id: uuid, status: 'SUCCESS', response: reply + '\n' } })
  }
  out({ type: 'thread.started', thread_id: uuid })
  if (stdin.includes('HANG')) return void setInterval(() => {}, 1000)
  out({ type: 'turn.started' })
  out({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'x', status: 'in_progress' } })
  out({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'x', status: 'completed' } })
  if (stdin.includes('FAIL')) return out({ type: 'turn.failed', error: { message: 'usage limit reached' } })
  out({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: `got:${stdin.slice(0, 20).replace(/\n/g, ' ')}` } })
  out({ type: 'turn.completed', usage: {} })
})
