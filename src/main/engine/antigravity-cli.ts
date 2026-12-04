import { execFile } from 'node:child_process'
import type { EngineStatus } from '../../shared/engine.ts'
import { spawnSpec } from './cli-run.ts'
import { findCli, parseVersion, versionAtLeast, type CliBinary } from './find.ts'
import { scrubbedEnv } from './tools.ts'

// Engine "Antigravity CLI": the person's own installed `agy`, signed in with their Google account.
// Detection lives here; the run itself (agy's ACP mode) is in antigravity-acp.ts.

export const ANTIGRAVITY_MIN_VERSION = '1.5.23'

/** Credential-looking variables are removed; agy keeps its own sign-in where it stores it. */
export const antigravityEnv = (): NodeJS.ProcessEnv => scrubbedEnv()

// ---- detection ----

function version(bin: CliBinary): Promise<string | null> {
  const s = spawnSpec(bin, ['--version'])
  return new Promise((resolve) => {
    execFile(s.file, s.args, { env: antigravityEnv(), timeout: 30_000, windowsHide: true }, (err, stdout) => resolve(err ? null : parseVersion(stdout)))
  })
}

/** Signed in = `agy models` lists models (it needs the account). Only that answer is used. */
function listsModels(bin: CliBinary): Promise<boolean> {
  const s = spawnSpec(bin, ['models'])
  return new Promise((resolve) => {
    execFile(s.file, s.args, { env: antigravityEnv(), timeout: 30_000, windowsHide: true, maxBuffer: 200_000 }, (err, stdout) => resolve(!err && /\S\t\S/.test(stdout)))
  })
}

export async function detectAntigravity(workspace: string | null): Promise<EngineStatus> {
  const base: EngineStatus = { engine: 'antigravity', state: 'notFound', minVersion: ANTIGRAVITY_MIN_VERSION }
  const bin = findCli('agy', workspace)
  if (!bin) return base
  const v = await version(bin)
  if (!v) return { ...base, state: 'error' }
  if (!versionAtLeast(v, ANTIGRAVITY_MIN_VERSION)) return { ...base, state: 'outdated', version: v }
  return { ...base, state: (await listsModels(bin)) ? 'ready' : 'signedOut', version: v }
}
