// A tiny MCP server over stdio, for tests only. Newline-delimited JSON-RPC.
import readline from 'node:readline'

const tools = [
  { name: 'echo', description: 'Echo text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'env', description: 'Report which environment variables this process can see', inputSchema: { type: 'object', properties: {} } },
  { name: 'hang', description: 'Never answers', inputSchema: { type: 'object', properties: {} } }
]
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (m.id === undefined) return
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1' } } })
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools } })
  if (m.method === 'tools/call') {
    const { name, arguments: args } = m.params
    if (name === 'hang') return
    if (name === 'echo') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `echo: ${args.text}` }] } })
    if (name === 'env') {
      const seen = Object.keys(process.env).filter((k) => /OPENAI|ANTHROPIC|MOCK_SECRET/.test(k))
      return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ seen, secret: process.env.MOCK_SECRET ?? null, pid: process.pid }) }] } })
    }
    return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'nope' }], isError: true } })
  }
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no such method' } })
})
rl.on('close', () => process.exit(0))
