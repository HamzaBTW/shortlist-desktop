// A stand-in for the codex and gemini programs, for tests only. It records what it was given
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
  const isGemini = argv.includes('--output-format')
  const uuid = argv.find((a) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a)) ?? randomUUID()
  if (isGemini) {
    if (stdin.includes('SIGNIN')) {
      process.stdout.write('Opening authentication page in your browser. Do you want to continue? [Y/n]: \n')
      return void setInterval(() => {}, 1000)
    }
    out({ type: 'init', session_id: uuid, model: 'mock' })
    if (stdin.includes('HANG')) return void setInterval(() => {}, 1000)
    out({ type: 'message', role: 'assistant', content: 'Let me ', delta: true })
    out({ type: 'message', role: 'assistant', content: 'look.', delta: true })
    out({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 't1', parameters: {} })
    out({ type: 'tool_result', tool_id: 't1', status: 'success', output: 'x' })
    out({ type: 'message', role: 'assistant', content: `got:${stdin.slice(0, 20).replace(/\n/g, ' ')}`, delta: true })
    if (stdin.includes('FAIL')) return out({ type: 'result', status: 'error', error: { type: 'Error', message: 'quota exceeded' } })
    return out({ type: 'result', status: 'success', stats: {} })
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
