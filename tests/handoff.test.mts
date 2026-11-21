import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import type { ClipOffer } from '../src/shared/clip.ts'
import { HANDOFF_MAX_BYTES, handoffName, parseHandoff } from '../src/shared/handoff.ts'
import { handoffAddress, setPending, startHandoffServer, takePending } from '../src/main/handoff.ts'

const DESCRIPTION =
  'Assist in researching emerging AI tools, frameworks and techniques. Support the development and testing of AI/ML models and applications. Explore generative AI, large language models and prompt engineering with Python. Help build chatbots and automation under the guidance of senior engineers.'
const CLIP = `SHORTLIST-CLIP/1\nTitle: Data Analyst\nCompany: Acme Group\nLocation: Dubai\nLink: https://ae.indeed.com/viewjob?jk=1908d2256c8e5456&utm_source=x\n---\n${DESCRIPTION}`
const message = (text: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ type: 'clip', sent: 1, text, ...extra })

test('the pipe name is made from the user name the same way every time', () => {
  assert.equal(handoffName('Hamza'), 'shortlist-handoff-hamza')
  assert.equal(handoffName('Ann Marie.O\'Neil'), 'shortlist-handoff-ann_marie_o_neil')
  assert.equal(handoffName('x'.repeat(80)), `shortlist-handoff-${'x'.repeat(40)}`)
  assert.equal(handoffName(''), 'shortlist-handoff-user')
  assert.equal(handoffName('Sam', 'dev AB12'), 'shortlist-handoff-sam-dev_ab12')
  assert.ok(!/[\\/:\0]/.test(handoffName('a\\b/c:d\0e')), 'no path characters')
})

test('a valid clip message is read like a clipboard clip, with the link cleaned', () => {
  const offer = parseHandoff(message(CLIP))
  assert.ok(offer)
  assert.equal(offer.title, 'Data Analyst')
  assert.equal(offer.company, 'Acme Group')
  assert.equal(offer.location, 'Dubai')
  assert.equal(offer.link, 'https://ae.indeed.com/viewjob?jk=1908d2256c8e5456')
  assert.ok(!offer.input.includes('indeed.com'), 'the link is kept apart from the text for /apply')
})

test('anything that is not one clip message is dropped', () => {
  for (const raw of [
    '',
    'not json',
    '[]',
    'null',
    '"SHORTLIST-CLIP/1"',
    JSON.stringify({ type: 'open', text: CLIP }),
    JSON.stringify({ type: 'clip' }),
    JSON.stringify({ type: 'clip', text: 42 }),
    JSON.stringify({ type: 'clip', text: 'just some text, not a clip' }),
    JSON.stringify({ type: 'clip', text: CLIP.replace(DESCRIPTION, 'short') }),
    42,
    null,
    undefined
  ]) {
    assert.equal(parseHandoff(raw), null, String(raw).slice(0, 40))
  }
  assert.equal(parseHandoff(message(CLIP, { command: 'rm -r /', path: 'C:\\x' }))?.title, 'Data Analyst', 'extra fields are ignored, never used')
  assert.equal(parseHandoff('{'.repeat(HANDOFF_MAX_BYTES + 1)), null, 'too long is refused unread')
})

test('the waiting job has one slot and is cleared when taken', () => {
  const a = { title: 'A' } as ClipOffer
  const b = { title: 'B' } as ClipOffer
  assert.equal(takePending(), null)
  setPending(a)
  setPending(b)
  assert.equal(takePending(), b)
  assert.equal(takePending(), null)
})

/**
 * One connection like the helper's: write one line, keep the connection open, read the answer.
 * (null: the app closed the connection without answering.) end: close the sending side after writing.
 */
function send(address: string, payload: string | Buffer, { newline = true }: { newline?: boolean } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = net.connect(address)
    let answer = ''
    socket.on('data', (d) => (answer += d))
    socket.on('close', () => resolve(answer || null))
    socket.on('error', () => resolve(null))
    socket.on('connect', () => socket.write(newline ? Buffer.concat([Buffer.from(payload), Buffer.from([0x0a])]) : payload))
  })
}

const address = (): string => handoffAddress(`shortlist-test-${randomUUID().slice(0, 8)}`, tmpdir())

test('the pipe hands on a valid job and answers ok', async () => {
  const got: ClipOffer[] = []
  const addr = address()
  const server = await startHandoffServer({ address: addr, onOffer: (o) => got.push(o) })
  assert.ok(server)
  try {
    assert.equal(await send(addr, message(CLIP)), 'ok')
    assert.equal(got.length, 1)
    assert.equal(got[0]!.title, 'Data Analyst')
  } finally {
    server.close()
  }
})

test('the pipe refuses anything else and never calls the app', async () => {
  const got: ClipOffer[] = []
  const addr = address()
  const server = await startHandoffServer({ address: addr, onOffer: (o) => got.push(o), timeoutMs: 300 })
  assert.ok(server)
  try {
    assert.equal(await send(addr, 'hello'), 'no')
    assert.equal(await send(addr, 'x', { newline: false }), null, 'without a newline the app waits (here: until the time limit drops it)')
    assert.equal(await send(addr, JSON.stringify({ type: 'clip', text: 'nope' })), 'no')
    assert.equal(await send(addr, ''), 'no')
    assert.equal(got.length, 0)
    assert.equal(await send(addr, message(CLIP) + String.fromCharCode(10) + message(CLIP)), 'ok', 'only the first line is read')
    assert.equal(got.length, 1)
  } finally {
    server.close()
  }
})

test('a message over the size limit is dropped without an answer', async () => {
  const got: ClipOffer[] = []
  const addr = address()
  const server = await startHandoffServer({ address: addr, onOffer: (o) => got.push(o), maxBytes: 1000 })
  assert.ok(server)
  try {
    assert.equal(await send(addr, Buffer.alloc(5000, 97)), null)
    assert.equal(got.length, 0)
    assert.equal(await send(addr, message(CLIP)), 'ok', 'the pipe still works afterwards')
  } finally {
    server.close()
  }
})

test('a connection that says nothing is dropped after the time limit', async () => {
  const addr = address()
  const server = await startHandoffServer({ address: addr, onOffer: () => {}, timeoutMs: 150 })
  assert.ok(server)
  try {
    const started = Date.now()
    const closed = await new Promise<number>((resolve) => {
      const socket = net.connect(addr)
      socket.on('close', () => resolve(Date.now() - started))
      socket.on('error', () => {})
    })
    assert.ok(closed < 2000, `closed after ${closed} ms`)
  } finally {
    server.close()
  }
})

test('a second copy cannot take the same pipe, and the pipe is free again after close', async () => {
  const addr = address()
  const first = await startHandoffServer({ address: addr, onOffer: () => {} })
  assert.ok(first)
  assert.equal(await startHandoffServer({ address: addr, onOffer: () => {} }), null)
  first.close()
  const again = await startHandoffServer({ address: addr, onOffer: () => {} })
  assert.ok(again)
  again.close()
})
