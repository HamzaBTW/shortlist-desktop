import { session, type Session } from 'electron'
import type { FetchFn } from './providers/types'

// Every provider request goes through its own locked Electron session: one host, no cache on disk,
// no permissions, no cookies, no redirects. The address and credentials are set by the app, so
// nothing in the person's environment (proxy-style variables, base URLs) is picked up.

const sessions = new Map<string, Session>()

/** `allowed` is one exact origin (https://api.openai.com, http://localhost:11434); any other scheme, host or port is cancelled. */
export function lockedFetch(allowed: string): FetchFn {
  let s = sessions.get(allowed)
  if (!s) {
    s = session.fromPartition(`shortlist-provider-${allowed.replace(/[^a-z0-9.-]/gi, '_')}`, { cache: false })
    s.setPermissionRequestHandler((_c, _p, cb) => cb(false))
    s.setPermissionCheckHandler(() => false)
    s.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, cb) => {
      let ok = false
      try {
        const u = new URL(details.url)
        ok = u.origin === allowed
      } catch {
        ok = false
      }
      cb({ cancel: !ok })
    })
    sessions.set(allowed, s)
  }
  const locked = s
  return (url, init) => locked.fetch(url, { ...init, credentials: 'omit', redirect: 'error' })
}
