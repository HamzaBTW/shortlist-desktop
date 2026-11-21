// The local pipe the browser button's helper talks to. No electron here, so it can be tested alone.
//
// A Windows named pipe (or a Unix socket in the app's data folder) is NOT a network port: it is reachable
// only from this computer. One connection carries one message and is closed. The message is read with
// hard limits (size, time, connections) and handed on only if it is a valid clip (shared/handoff.ts).
// The app answers "ok" or "no" and nothing else; no answer ever carries data.

import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { ClipOffer } from '../shared/clip.ts'
import { HANDOFF_ACCEPTED, HANDOFF_MAX_BYTES, HANDOFF_REFUSED, parseHandoff } from '../shared/handoff.ts'

export interface HandoffServer {
  close(): void
}

export interface HandoffOptions {
  /** The pipe's address: \\.\pipe\<name> on Windows, a socket file elsewhere (see handoffAddress). */
  address: string
  onOffer: (offer: ClipOffer) => void
  /** A connection that sends nothing for this long is dropped. */
  timeoutMs?: number
  maxBytes?: number
}

/** Where the pipe lives: a named pipe on Windows, a socket file in the app's data folder elsewhere. */
export function handoffAddress(name: string, dir: string, platform: string = process.platform): string {
  return platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(dir, `${name}.sock`)
}

/** Is something already listening on a socket file? (A leftover file from a crash is not.) */
function isLive(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(address)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })
}

function listen(server: net.Server, address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const fail = (): void => resolve(false)
    server.once('error', fail)
    server.listen(address, () => {
      server.off('error', fail)
      resolve(true)
    })
  })
}

/**
 * Starts listening. Resolves null if the address is already taken by a live listener (another copy of
 * the app) or cannot be opened: the hand-over is then simply unavailable and the clipboard still works.
 */
export async function startHandoffServer(opts: HandoffOptions): Promise<HandoffServer | null> {
  const timeoutMs = opts.timeoutMs ?? 5000
  const maxBytes = opts.maxBytes ?? HANDOFF_MAX_BYTES
  const unixSocket = !opts.address.startsWith('\\\\')

  // Windows named pipes cannot be half-closed: a client that closes its sending side loses the connection
  // and never sees the answer. So a message ends itself: one line of JSON ending in a newline. The app
  // answers as soon as the line is complete. A client that closes without the newline is read as it stands.
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      const text = Buffer.concat(chunks).toString('utf8')
      const end = text.indexOf(String.fromCharCode(10))
      const line = end >= 0 ? text.slice(0, end) : text
      const offer = parseHandoff(line)
      if (offer) opts.onOffer(offer)
      socket.end(offer ? HANDOFF_ACCEPTED : HANDOFF_REFUSED)
    }
    socket.setTimeout(timeoutMs, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('data', (chunk: Buffer) => {
      if (done) return
      size += chunk.length
      if (size > maxBytes) {
        // Too large to be a clip: stop reading it at all.
        done = true
        socket.destroy()
        return
      }
      chunks.push(chunk)
      if (chunk.includes(0x0a)) finish()
    })
    socket.on('end', finish)
  })
  server.maxConnections = 8

  if (unixSocket) {
    try {
      mkdirSync(path.dirname(opts.address), { recursive: true, mode: 0o700 })
      if (existsSync(opts.address) && !(await isLive(opts.address))) unlinkSync(opts.address)
    } catch {
      return null
    }
  }
  if (!(await listen(server, opts.address))) return null
  if (unixSocket) {
    try {
      chmodSync(opts.address, 0o600)
    } catch {
      server.close()
      return null
    }
  }
  server.on('error', () => {})
  return {
    close: () => {
      server.close()
      if (unixSocket) {
        try {
          unlinkSync(opts.address)
        } catch {
          // already gone
        }
      }
    }
  }
}

// The newest job handed over and not yet taken by the screens. One slot: a newer job replaces it.
let pending: ClipOffer | null = null

export function setPending(offer: ClipOffer | null): void {
  pending = offer
}

/** The screens ask for the waiting job; asking clears it. */
export function takePending(): ClipOffer | null {
  const offer = pending
  pending = null
  return offer
}
