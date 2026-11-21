// The browser button's hand-over: the small helper the browser starts passes one message to the
// running app over a local pipe. Pure; the pipe itself is in src/main/handoff.ts.
//
// The message is NOT trusted, exactly like the clipboard block (see clip.ts): it is JSON with a type and
// the same SHORTLIST-CLIP/1 text, and the text goes through the same reader. Anything else is dropped.
// Nothing in the message is ever run, opened or used as a path.
//
// Wire format (the helper must follow it): connect to the pipe, write ONE line of JSON ending in a
// newline, keep the connection open, read the answer ("ok" or "no"), close. Do not close the sending side
// first: a Windows named pipe cannot be half-closed and the answer would be lost.

import { clipOffer, MAX_CLIP_CHARS, type ClipOffer } from './clip.ts'

/** A message longer than this is refused before it is read at all (UTF-8 is up to 4 bytes a character). */
export const HANDOFF_MAX_BYTES = MAX_CLIP_CHARS * 4 + 4096
/** What the app answers on the pipe, so the helper can tell the browser whether the job was taken. */
export const HANDOFF_ACCEPTED = 'ok'
export const HANDOFF_REFUSED = 'no'

/**
 * The pipe's name for one person on one computer. The helper builds the same name from the user name:
 * lower case, every character outside a-z, 0-9, "_" and "-" becomes "_", at most 40 characters.
 * scope separates a development build or a test from the installed app ("" for the installed app).
 */
export function handoffName(user: string, scope = ''): string {
  const clean = (s: string, max: number): string => s.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, max)
  const who = clean(user, 40) || 'user'
  const extra = clean(scope, 24)
  return `shortlist-handoff-${who}${extra ? `-${extra}` : ''}`
}

/** Reads one message from the helper: a clip, or null if it is anything else. */
export function parseHandoff(raw: unknown): ClipOffer | null {
  if (typeof raw !== 'string' || raw.length > HANDOFF_MAX_BYTES) return null
  let msg: unknown
  try {
    msg = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null
  const m = msg as { type?: unknown; text?: unknown }
  if (m.type !== 'clip' || typeof m.text !== 'string') return null
  return clipOffer(m.text)
}
