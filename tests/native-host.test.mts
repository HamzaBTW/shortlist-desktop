import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { startHandoffServer } from '../src/main/handoff.ts'
import { CLIPPER_EXTENSION_ID, HOST_REGISTRY_KEYS, NATIVE_HOST_NAME, hostBat, hostManifest } from '../src/shared/native-host.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const HELPER = path.join(ROOT, 'helper', 'shortlist-host.ps1')
const DESCRIPTION =
  'Assist in researching emerging AI tools, frameworks and techniques. Support the development and testing of AI/ML models and applications. Explore generative AI, large language models and prompt engineering with Python. Help build chatbots and automation under the guidance of senior engineers.'
const CLIP = `SHORTLIST-CLIP/1\nTitle: Data Analyst\nCompany: Acme Group\nLocation: Dubai\nLink: https://ae.indeed.com/viewjob?jk=1908d2256c8e5456\n---\n${DESCRIPTION}`

test('the host manifest names exactly one extension and the helper launcher', () => {
  const m = hostManifest('C:\\data\\shortlist-host.bat')
  assert.equal(m.name, NATIVE_HOST_NAME)
  assert.equal(m.type, 'stdio')
  assert.equal(m.path, 'C:\\data\\shortlist-host.bat')
  assert.deepEqual(m.allowed_origins, [`chrome-extension://${CLIPPER_EXTENSION_ID}/`])
})

test('registry entries are per user and end in the host name', () => {
  assert.equal(HOST_REGISTRY_KEYS.length, 2)
  for (const key of HOST_REGISTRY_KEYS) {
    assert.ok(key.startsWith('HKCU\\'), key)
    assert.ok(key.endsWith(`\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`), key)
  }
})

test('the uninstaller removes exactly the entries the app writes', () => {
  const nsh = readFileSync(path.join(ROOT, 'build', 'installer.nsh'), 'utf8')
  const removed = [...nsh.matchAll(/DeleteRegKey HKCU "([^"]+)"/g)].map((m) => 'HKCU\\' + m[1])
  assert.deepEqual(removed.sort(), [...HOST_REGISTRY_KEYS].sort())
})

test('the launcher quotes its values, doubles percent signs and refuses what cannot be quoted', () => {
  const bat = hostBat({ script: 'C:\\App\\helper\\shortlist-host.ps1', pipe: 'shortlist-handoff-ann', exe: 'C:\\100%\\Shortlist.exe', exeArgs: [] })
  assert.ok(bat)
  assert.ok(bat.includes('-File "C:\\App\\helper\\shortlist-host.ps1"'))
  assert.ok(bat.includes('-Pipe "shortlist-handoff-ann"'))
  assert.ok(bat.includes('-Exe "C:\\100%%\\Shortlist.exe"'))
  assert.ok(bat.includes('-ExeArgs ""'))
  assert.ok(bat.includes('-ExecutionPolicy Bypass'))
  for (const bad of ['a"b', 'a\nb', 'a\rb', 'a\0b']) {
    assert.equal(hostBat({ script: 'x', pipe: 'p', exe: bad, exeArgs: [] }), null, JSON.stringify(bad))
  }
})

test('the installer ships the helper next to the browser button', () => {
  const yml = readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8')
  assert.match(yml, /from: helper\s+to: helper/)
  assert.match(yml, /include: build\/installer\.nsh/)
})

test('the helper script has no network code and no file access', () => {
  const ps = readFileSync(HELPER, 'utf8')
  for (const word of ['Invoke-WebRequest', 'Invoke-RestMethod', 'Net.Sockets', 'WebClient', 'HttpClient', 'Set-Content', 'Out-File', 'Add-Content', 'Invoke-Expression', 'iex ']) {
    assert.ok(!ps.includes(word), word)
  }
})

// ---- the helper itself, run for real (Windows only: it is a PowerShell script over a named pipe)

const onWindows = process.platform === 'win32'

function frame(obj: unknown): Buffer {
  const body = Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8')
  const head = Buffer.alloc(4)
  head.writeInt32LE(body.length)
  return Buffer.concat([head, body])
}

/** Runs the helper like the browser does: one framed message in, one framed reply out. */
function runHelper(args: string[], input: Buffer): Promise<{ reply: { ok: boolean; started: boolean } | null; ms: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER, ...args], { windowsHide: true })
    const out: Buffer[] = []
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.on('close', () => {
      const all = Buffer.concat(out)
      const len = all.length >= 4 ? all.readInt32LE(0) : -1
      const ok = len >= 0 && all.length === 4 + len
      resolve({ reply: ok ? JSON.parse(all.subarray(4).toString('utf8')) : null, ms: Date.now() - t0 })
    })
    child.stdin.end(input)
  })
}

const pipeAddress = (name: string): string => `\\\\.\\pipe\\${name}`
const newName = (): string => `shortlist-test-${randomUUID().slice(0, 8)}`

test('helper: hands a clip to the running app and says it was taken', { skip: !onWindows, timeout: 30000 }, async () => {
  const name = newName()
  const got: string[] = []
  const server = await startHandoffServer({ address: pipeAddress(name), onOffer: (o) => got.push(o.title) })
  assert.ok(server)
  try {
    const { reply } = await runHelper(['-Pipe', name, '-Exe', 'C:\\does\\not\\exist.exe'], frame({ type: 'clip', sent: 1, text: CLIP }))
    assert.deepEqual(reply, { ok: true, started: false })
    assert.deepEqual(got, ['Data Analyst'])
  } finally {
    server.close()
  }
})

test('helper: keeps non-ASCII text intact', { skip: !onWindows, timeout: 30000 }, async () => {
  const name = newName()
  const got: string[] = []
  const server = await startHandoffServer({ address: pipeAddress(name), onOffer: (o) => got.push(o.company) })
  assert.ok(server)
  try {
    const text = CLIP.replace('Acme Group', 'Zürich Café – شركة')
    const { reply } = await runHelper(['-Pipe', name, '-Exe', 'x'], frame({ type: 'clip', text }))
    assert.deepEqual(reply, { ok: true, started: false })
    assert.deepEqual(got, ['Zürich Café – شركة'])
  } finally {
    server.close()
  }
})

test('helper: a clip the app refuses is reported as not taken', { skip: !onWindows, timeout: 30000 }, async () => {
  const name = newName()
  const server = await startHandoffServer({ address: pipeAddress(name), onOffer: () => {} })
  assert.ok(server)
  try {
    const { reply } = await runHelper(['-Pipe', name, '-Exe', 'x'], frame({ type: 'clip', text: 'SHORTLIST-CLIP/1\nnot a real job' }))
    assert.deepEqual(reply, { ok: false, started: false })
  } finally {
    server.close()
  }
})

test('helper: refuses anything that is not a clip message and never touches the app', { skip: !onWindows, timeout: 60000 }, async () => {
  const name = newName()
  const got: unknown[] = []
  const server = await startHandoffServer({ address: pipeAddress(name), onOffer: (o) => got.push(o) })
  assert.ok(server)
  try {
    for (const input of [frame({ type: 'other', text: CLIP }), frame({ type: 'clip', text: 5 }), frame('not json'), Buffer.from([1, 2]), Buffer.alloc(0)]) {
      const { reply } = await runHelper(['-Pipe', name, '-Exe', 'x'], input)
      assert.deepEqual(reply, { ok: false, started: false })
    }
    assert.deepEqual(got, [])
  } finally {
    server.close()
  }
})

test('helper: app not running and cannot be started -> not taken, quickly', { skip: !onWindows, timeout: 30000 }, async () => {
  const { reply, ms } = await runHelper(['-Pipe', newName(), '-Exe', 'C:\\does\\not\\exist.exe'], frame({ type: 'clip', text: CLIP }))
  assert.deepEqual(reply, { ok: false, started: false })
  assert.ok(ms < 15000, `took ${ms} ms`)
})

test('helper: starts the app when it is not running, then hands over the job', { skip: !onWindows, timeout: 40000 }, async () => {
  const name = newName()
  const dir = mkdtempSync(path.join(tmpdir(), 'shortlist-helper-'))
  const out = path.join(dir, 'got.txt')
  // A stand-in "app": starts listening after a moment, records the job, and exits.
  const standIn = path.join(dir, 'app.mjs')
  writeFileSync(
    standIn,
    `import net from 'node:net'
import fs from 'node:fs'
setTimeout(() => {
  const s = net.createServer({ allowHalfOpen: true }, (c) => {
    let t = ''
    c.on('data', (d) => { t += d; if (t.includes('\\n')) { fs.writeFileSync(${JSON.stringify(out)}, t); c.end('ok'); setTimeout(() => process.exit(0), 200) } })
  })
  s.listen(${JSON.stringify(pipeAddress(name))})
}, 700)
`
  )
  const { reply } = await runHelper(['-Pipe', name, '-Exe', process.execPath, '-ExeArgs', standIn + '|--second'], frame({ type: 'clip', text: CLIP }))
  assert.deepEqual(reply, { ok: true, started: true })
  const sent = JSON.parse(readFileSync(out, 'utf8').trim())
  assert.deepEqual(Object.keys(sent).sort(), ['text', 'type'])
  assert.equal(sent.type, 'clip')
  assert.equal(sent.text, CLIP)
})
