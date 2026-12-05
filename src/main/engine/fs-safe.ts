import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'

// Path checks for the built-in file tools. Every path is resolved to its real location first
// (symbolic links and Windows junctions followed), so a link inside the folder that points
// outside it can't be used to read or change files elsewhere.

const win = process.platform === 'win32'
const norm = (p: string): string => (win ? p.toLowerCase() : p)

function within(base: string, full: string): boolean {
  const rel = path.relative(norm(base), norm(full))
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
}

/** Folders the framework's own code lives in: changes there always ask, whatever the settings. */
export const PROTECTED_DIRS = ['.claude', 'tools'] as const

export type Resolved = { ok: true; full: string; rel: string; protectedPath: boolean } | { ok: false; reason: 'outsideFolder' }

/** The deepest part of the path that exists, resolved for real, with the rest put back on. */
function realish(full: string): string {
  let existing = full
  const rest: string[] = []
  while (!existsSync(existing)) {
    const parent = path.dirname(existing)
    if (parent === existing) break
    rest.unshift(path.basename(existing))
    existing = parent
  }
  let real: string
  try {
    real = realpathSync.native(existing)
  } catch {
    real = existing
  }
  return path.join(real, ...rest)
}

export function resolveSafe(workspace: string, input: unknown): Resolved {
  if (typeof input !== 'string' || input.length === 0 || input.includes('\0')) return { ok: false, reason: 'outsideFolder' }
  const rawBase = path.resolve(workspace)
  const base = realish(rawBase)
  const lexical = path.resolve(base, input)
  const real = realish(lexical)
  // Both the typed path (against the folder as given or as resolved, e.g. Windows 8.3 short names)
  // and where it really leads must be inside the folder.
  if ((!within(base, lexical) && !within(rawBase, lexical)) || !within(base, real)) return { ok: false, reason: 'outsideFolder' }
  const rel = path.relative(base, real)
  const first = rel.split(path.sep)[0] ?? ''
  const protectedPath = (PROTECTED_DIRS as readonly string[]).some((d) => norm(d) === norm(first))
  return { ok: true, full: real, rel, protectedPath }
}
