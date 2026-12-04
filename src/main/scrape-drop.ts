import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { DropWaitingResult } from '../shared/search.ts'
import { findProgram } from './engine/find.ts'

// "Start fresh" for jobs that were found but never ranked: they are closed with the framework's
// own tools/scrape_state.py (plain Python, no model, no network), the same pattern as
// outcome-record.ts. The app writes nothing itself. The tool closes only entries that are still
// "new"; a ranked, applied or otherwise advanced entry is reported and left alone, so even a bad
// request from the screens can't discard work.

const MAX_KEYS = 2000
const MAX_KEY_LENGTH = 300
/** One command line stays well under the Windows limit. */
const MAX_BATCH_CHARS = 6000

/** Valid keys only. A comma would split a key in the tool's comma-separated list, so those can't be closed this way. */
export function cleanDropKeys(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_KEYS) return null
  if (!raw.every((k) => typeof k === 'string' && k.length > 0 && k.length <= MAX_KEY_LENGTH && !/[\0\r\n]/.test(k))) return null
  return [...new Set((raw as string[]).filter((k) => !k.includes(',')))]
}

/** Splits the keys into command lines of a safe size. */
export function batchKeys(keys: string[]): string[][] {
  const batches: string[][] = []
  let current: string[] = []
  let size = 0
  for (const k of keys) {
    if (current.length > 0 && size + k.length + 1 > MAX_BATCH_CHARS) {
      batches.push(current)
      current = []
      size = 0
    }
    current.push(k)
    size += k.length + 1
  }
  if (current.length > 0) batches.push(current)
  return batches
}

/** `-I` (isolated Python), the tool, `drop`, and the keys as one `--keys=` value so none can be read as an option. */
export function dropArgs(tool: string, keys: string[]): string[] {
  return ['-I', tool, 'drop', `--keys=${keys.join(',')}`]
}

export interface DropDeps {
  /** Runs Python; the result's stdout is the tool's JSON line. */
  run: (python: string, args: string[], cwd: string) => Promise<{ code: number | 'missing'; stdout: string }>
  findPython: (name: string, workspace: string) => string | null
}

const realDeps: DropDeps = {
  run: (python, args, cwd) =>
    new Promise((resolve) => {
      execFile(python, args, { cwd, timeout: 30_000, windowsHide: true, maxBuffer: 1_000_000 }, (error, stdout) => {
        if (!error) return resolve({ code: 0, stdout })
        const e = error as NodeJS.ErrnoException & { code?: number | string }
        resolve({ code: e.code === 'ENOENT' ? 'missing' : typeof e.code === 'number' ? e.code : 1, stdout: stdout ?? '' })
      })
    }),
  // Python is started by its full path, never a bare name: see findProgram.
  findPython: (name, workspace) => findProgram([name], workspace)
}

export async function dropWaiting(workspace: string, raw: unknown, deps: DropDeps = realDeps): Promise<DropWaitingResult> {
  const keys = cleanDropKeys(raw)
  if (!keys) return { ok: false, reason: 'badInput' }
  if (keys.length === 0) return { ok: true, dropped: 0 }
  const tool = path.join(workspace, 'tools', 'scrape_state.py')
  if (!existsSync(tool)) return { ok: false, reason: 'unavailable' }
  for (const name of process.platform === 'win32' ? ['python.exe', 'py.exe'] : ['python3', 'python']) {
    const python = deps.findPython(name, workspace)
    if (!python) continue
    let dropped = 0
    let gone = false
    for (const batch of batchKeys(keys)) {
      const args = dropArgs(tool, batch)
      const r = await deps.run(python, name === 'py.exe' ? ['-3', ...args] : args, workspace)
      if (r.code === 'missing') {
        gone = true
        break
      }
      if (r.code !== 0) return { ok: false, reason: 'unavailable' }
      try {
        const out = JSON.parse(r.stdout.trim().split('\n').pop() ?? '') as { dropped?: unknown }
        dropped += Array.isArray(out.dropped) ? out.dropped.length : 0
      } catch {
        return { ok: false, reason: 'unavailable' }
      }
    }
    if (gone) continue
    return { ok: true, dropped }
  }
  return { ok: false, reason: 'unavailable' }
}
