// The text block the browser button puts on the clipboard, and how the app reads it. Pure.
//
// The block is NOT trusted. Any web page can write the same marker line to the clipboard, so a
// block is only ever treated as pasted posting text: it goes to /apply like text the person typed,
// and the framework's posting gate still runs on it. The marker only tells the app "offer this";
// it proves nothing about where the text came from.
//
// The extension writes the same format in extension/shortlist-clipper/capture.js. A test builds a
// block with that code and reads it back here, so the two cannot drift apart unnoticed.

import { isIndeedHost } from './links.ts'

export const CLIP_MARKER = 'SHORTLIST-CLIP/1'
/** A block longer than this is refused before it is read at all. */
export const MAX_CLIP_CHARS = 200_000
/** The posting text kept from a block; with the header lines it stays under the run input limit (60,000). */
export const MAX_DESCRIPTION = 50_000
// A real posting is far longer; shorter text is a preview or a fragment (the extension refuses it too).
const MIN_DESCRIPTION = 200
const FIELD_MAX = 160

// Control characters (except newline and tab) and the bidirectional overrides that can make text
// read differently from how it is stored.
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g

export interface Clip {
  title: string
  company: string
  location: string
  /** The page's own address, cleaned: https, an Indeed host, no tracking parameters. null if absent or refused. */
  link: string | null
  description: string
}

/** What the screens get: the fields to show, the text to send to /apply, and the link to keep. */
export interface ClipOffer {
  title: string
  company: string
  location: string
  link: string | null
  /** The posting text for /apply. It never contains the link (see clipInput). */
  input: string
  chars: number
}

function field(value: string): string {
  return value.replace(HIDDEN, '').replace(/\s+/g, ' ').trim().slice(0, FIELD_MAX)
}

/** Only a clean https Indeed address, reduced to its job (jk) or its path; anything else is dropped. */
function cleanLink(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !isIndeedHost(url.hostname)) return null
    const jk = url.searchParams.get('jk') ?? url.searchParams.get('vjk')
    if (jk && /^[0-9a-f]{8,32}$/i.test(jk)) return `${url.origin}/viewjob?jk=${jk.toLowerCase()}`
    return `${url.origin}${url.pathname}`
  } catch {
    return null
  }
}

/** Reads a clipboard text as a clip; null if it is not one, is too long, or has no real description. */
export function parseClip(raw: unknown): Clip | null {
  if (typeof raw !== 'string' || raw.length > MAX_CLIP_CHARS) return null
  const lines = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')
  if ((lines[0] ?? '').trim() !== CLIP_MARKER) return null
  const sep = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
  if (sep < 0) return null

  const head: Record<string, string> = {}
  for (const line of lines.slice(1, sep)) {
    const m = /^(Title|Company|Location|Link):[ \t]*(.*)$/.exec(line)
    if (m && !(m[1]! in head)) head[m[1]!] = m[2]!
  }
  const description = lines
    .slice(sep + 1)
    .join('\n')
    .replace(HIDDEN, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_DESCRIPTION)
    .trim()
  const title = field(head.Title ?? '')
  // A card snippet cut off with an ellipsis is not the posting.
  if (/(?:\.\.\.|…)\s*$/.test(description) && description.length < 1000) return null
  if (!title || description.length < MIN_DESCRIPTION) return null
  return {
    title,
    company: field(head.Company ?? ''),
    location: field(head.Location ?? ''),
    link: head.Link ? cleanLink(head.Link.trim()) : null,
    description
  }
}

/**
 * The text /apply receives. The first line becomes the job's name on the board. The link is left out
 * on purpose: a posting link in the text could send the command down its Indeed-link branch, or be
 * picked up as the posting's own link. It is kept on the job instead (ClipOffer.link).
 */
export function clipInput(clip: Clip): string {
  const first = clip.company ? `${clip.title} — ${clip.company}` : clip.title
  const where = clip.location ? `Location: ${clip.location}\n` : ''
  return `${first}\n${where}\n${clip.description}`
}

/** A clipboard text, as the screens may see it: only a valid clip gets through, nothing else. */
export function clipOffer(raw: unknown): ClipOffer | null {
  const clip = parseClip(raw)
  if (!clip) return null
  const input = clipInput(clip)
  return { title: clip.title, company: clip.company, location: clip.location, link: clip.link, input, chars: clip.description.length }
}
