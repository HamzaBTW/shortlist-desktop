import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { isPrivateHost } from '../../shared/api-key.ts'

// The built-in WebFetch tool. It only ever reads public web pages: http(s) only, no user:pass,
// no private / loopback / link-local address (checked on the address actually connected to, so a
// name that resolves privately is refused too), every redirect re-checked, a size cap, a timeout.
// The page is reduced to plain text so scripts and styles never reach the model.

export const MAX_PAGE_BYTES = 1_000_000
const MAX_REDIRECTS = 3
const TIMEOUT_MS = 20_000

export type FetchUrlCheck = { ok: true; url: URL } | { ok: false; reason: string }

export function checkFetchUrl(raw: unknown): FetchUrlCheck {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2000) return { ok: false, reason: 'not a web address' }
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { ok: false, reason: 'not a web address' }
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'only http and https addresses are allowed' }
  if (u.username || u.password) return { ok: false, reason: 'addresses with a user name or password are not allowed' }
  if (isPrivateHost(u.hostname)) return { ok: false, reason: 'addresses on this computer or a private network are not allowed' }
  return { ok: true, url: u }
}

/** True for an address the app must never connect to. Takes a resolved IP literal. */
export function isPrivateAddress(address: string): boolean {
  return net.isIP(address) !== 0 && isPrivateHost(address)
}

/** A dns.lookup that refuses private answers (DNS rebinding and "name that points inward"). */
export const publicLookup: typeof dns.lookup = ((hostname: string, options: unknown, cb: unknown) => {
  const done = (typeof options === 'function' ? options : cb) as (err: Error | null, address?: unknown, family?: number) => void
  const opts = typeof options === 'object' && options !== null ? (options as dns.LookupOptions) : {}
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return done(err)
    const list = addresses as dns.LookupAddress[]
    if (list.length === 0 || list.some((a) => isPrivateAddress(a.address))) return done(new Error('private address'))
    if (opts.all) return done(null, list)
    done(null, list[0]!.address, list[0]!.family)
  })
}) as typeof dns.lookup

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|br)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function once(url: URL, signal: AbortSignal): Promise<{ status: number; location: string | null; type: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const req = mod.request(url, { method: 'GET', lookup: publicLookup, timeout: TIMEOUT_MS, headers: { 'user-agent': 'Shortlist/1 (+local job-search tool)', accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' }, signal }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_PAGE_BYTES) {
          res.destroy()
          return
        }
        chunks.push(c)
      })
      const finish = (): void =>
        resolve({ status: res.statusCode ?? 0, location: typeof res.headers.location === 'string' ? res.headers.location : null, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks) })
      res.on('end', finish)
      res.on('close', finish)
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end()
  })
}

export async function fetchPage(raw: unknown, signal: AbortSignal): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  let check = checkFetchUrl(raw)
  if (!check.ok) return check
  let url = check.url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let r
    try {
      r = await once(url, signal)
    } catch {
      return { ok: false, reason: 'the page could not be reached (or pointed to a private address)' }
    }
    if (r.status >= 300 && r.status < 400 && r.location) {
      let next: string
      try {
        next = new URL(r.location, url).toString()
      } catch {
        return { ok: false, reason: 'bad redirect' }
      }
      check = checkFetchUrl(next)
      if (!check.ok) return { ok: false, reason: `redirect refused: ${check.reason}` }
      url = check.url
      continue
    }
    if (r.status < 200 || r.status >= 300) return { ok: false, reason: `the site answered ${r.status}` }
    if (!/^(text\/|application\/(xhtml|json|xml))/i.test(r.type) && r.type !== '') return { ok: false, reason: 'not a text page' }
    const body = r.body.toString('utf8')
    return { ok: true, text: /html/i.test(r.type) || /^\s*<(!doctype|html)/i.test(body) ? htmlToText(body) : body }
  }
  return { ok: false, reason: 'too many redirects' }
}
