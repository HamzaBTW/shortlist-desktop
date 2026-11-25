// Finding a job posting's web link in what a person pasted or a tracker row records. Pure.

const URL_AT_START = /https?:\/\/[^\s<>"')\]]+/i

/**
 * The browser button's "Copy a page report": a troubleshooting aid with only headings and snippets.
 * It is not a posting, so it is never sent to /apply.
 */
export function isPageReport(text: string): boolean {
  return /^[ \t]*SHORTLIST-PAGE-REPORT\/\d/m.test(text)
}

/** The first http(s) link in a text, without trailing punctuation; null when there is none. */
export function firstWebLink(text: string): string | null {
  const m = URL_AT_START.exec(text)
  if (!m) return null
  const url = m[0].replace(/[.,;:!?]+$/, '')
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

/**
 * Indeed's own sites: indeed.com and any subdomain (ae.indeed.com), and its country domains
 * (indeed.co.uk, indeed.fr). The same reach as the framework's rule that never fetches them.
 */
const INDEED_HOST = /^(?:[a-z0-9-]+\.)*indeed\.(?:com|co\.[a-z]{2}|[a-z]{2})$/i

export function isIndeedHost(hostname: string): boolean {
  return INDEED_HOST.test(hostname.trim())
}

/** True when the whole text is one link to an Indeed site (what a person pastes from the address bar). */
export function isIndeedLink(text: string): boolean {
  const trimmed = text.trim()
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false
  try {
    return isIndeedHost(new URL(trimmed).hostname)
  } catch {
    return false
  }
}

/**
 * The link a job's title should open: the tracker's source column first, then the link the job was
 * added with (kept apart from the text sent to the AI), else the first link in the pasted input.
 */
export function postingLink(
  source: string | null | undefined,
  input: string | null | undefined,
  link?: string | null
): string | null {
  return (source ? firstWebLink(source) : null) ?? (link ? firstWebLink(link) : null) ?? (input ? firstWebLink(input) : null)
}
