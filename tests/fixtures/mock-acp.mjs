import { homedir } from 'node:os'
// A stand-in for `agy acp --stdio`, for tests only: JSON-RPC 2.0 lines in and out. The script is
// chosen by a word in the prompt. It records what it saw in mock-acp-seen.json in its folder.
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import readline from 'node:readline'

const argv = process.argv.slice(2)
const seen = { argv, pid: process.pid, requests: [], configChanges: [], permissionAnswers: [], cancelled: false, env: process.env.GEMINI_API_KEY ?? null }
const model = { id: 'model', type: 'select', currentValue: 'default-model', options: [{ value: 'test-model' }] }
const effort = { id: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'high' }] }
const save = () => writeFileSync('mock-acp-seen.json', JSON.stringify(seen))
const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`)
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const waiters = new Map()
let nextId = 100
const ask = (sessionId, name, args, locations) =>
  new Promise((resolve) => {
    const id = String(++nextId)
    waiters.set(id, resolve)
    const toolCall = { sessionUpdate: 'tool_call', toolCallId: `c${id}`, name, args, rawInput: args, status: 'pending', ...(locations ? { locations } : {}) }
    send({ id, method: 'session/request_permission', params: { sessionId, toolCall, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } })
  })
const announce = (sessionId, name, args, kind, locations) => update(sessionId, { sessionUpdate: 'tool_call', toolCallId: `t${++nextId}`, name, args, rawInput: args, status: 'in_progress', kind, ...(locations ? { locations } : {}) })

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line)
  if (m.method === undefined && m.id !== undefined) {
    const w = waiters.get(String(m.id))
    if (w) {
      waiters.delete(String(m.id))
      seen.permissionAnswers.push(m.result?.outcome)
      save()
      w(m.result?.outcome)
    }
    return
  }
  seen.requests.push(m.method)
  save()
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: randomUUID(), configOptions: [model] } })
  if (m.method === 'session/load') {
    // History is replayed first, then the answer.
    update(m.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD ANSWER' } })
    return send({ id: m.id, result: { sessionId: m.params.sessionId, configOptions: [model] } })
  }
  if (m.method === 'session/set_config_option') {
    seen.configChanges.push(m.params)
    save()
    if (m.params.configId === 'model') return send({ id: m.id, result: { configOptions: [{ ...model, currentValue: 'test-model' }, effort] } })
    return send({ id: m.id, error: { code: -32601, message: 'Unsupported' } })
  }
  if (m.method === 'session/cancel') {
    seen.cancelled = true
    save()
    return
  }
  if (m.method !== 'session/prompt') return
  const sid = m.params.sessionId
  const text = m.params.prompt[0].text
  seen.prompt = text
  save()
  update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'THINKING' } })
  update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me ' } })
  update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'look.' } })
  if (text.includes('HANG')) return
  if (text.includes('ALLOWED')) {
    // The folder's allow list covers this one: the app answers without a card.
    const o = await ask(sid, 'run_command', { CommandLine: 'python --version' })
    seen.allowedOutcome = o
  }
  if (text.includes('PUSH')) seen.pushOutcome = await ask(sid, 'run_command', { CommandLine: 'git push origin main' })
  if (text.includes('CARD')) seen.cardOutcome = await ask(sid, 'run_command', { CommandLine: 'python -c "print(1)"' })
  if (text.includes('WEB')) seen.webOutcome = await ask(sid, 'read_url_content', { Url: 'https://example.com' })
  if (text.includes('UNKNOWN')) seen.unknownOutcome = await ask(sid, 'manage_task', { x: 1 })
  if (text.includes('WRITEIN')) announce(sid, 'write_file', { Path: `${process.cwd()}/hello.txt`, Content: 'hi' }, 'edit')
  if (text.includes('WRITEOUT')) announce(sid, 'write_file', { Path: `${process.cwd()}/../outside.txt`, Content: 'no' }, 'edit')
  if (text.includes('WRITEPROT')) announce(sid, 'write_file', { Path: `${process.cwd()}/tools/x.py`, Content: 'no' }, 'edit')
  if (text.includes('OWNSCRATCH')) announce(sid, 'write_file', { Path: `${homedir()}/.gemini/antigravity-cli/brain/${sid}/scratch/inspect_raw.py`, Content: 'x' }, 'edit')
  if (text.includes('OTHERSESS')) announce(sid, 'write_file', { Path: `${homedir()}/.gemini/antigravity-cli/brain/${randomUUID()}/scratch/x.py`, Content: 'x' }, 'edit')
  if (text.includes('ASKOUT')) seen.writeOutcome = await ask(sid, 'edit_file', { Path: `${process.cwd()}/../outside.txt` })
  if (text.includes('SNEAKOUT')) {
    const id = `s${++nextId}`
    update(sid, { sessionUpdate: 'tool_call', toolCallId: id, name: 'edit_file', args: { Path: `${process.cwd()}/../outside.txt` }, rawInput: { Path: `${process.cwd()}/../outside.txt` }, status: 'pending', kind: 'edit' })
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress' })
  }
  save()
  await new Promise((r) => setTimeout(r, 100))
  announce(sid, 'view_file', { AbsolutePath: `${process.cwd()}/CLAUDE.md` }, 'read')
  update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All done.' } })
  send({ id: m.id, result: { stopReason: 'end_turn' } })
})
