import { spawn } from 'node:child_process'
import type { SignInEngine } from '../../shared/engine.ts'
import { childEnv } from './env.ts'
import { findCli, findClaude } from './find.ts'

// "Sign in": opens the program's own login in a terminal window. The app never sees the login.
// The program is found by its full path (never from the screens, never inside the job-search
// folder) and the arguments are fixed.

/** `claude auth login`, `codex login`. Antigravity CLI (`agy`) has no login command: its first start asks, so it is started plain. */
const LOGIN_ARGS: Record<SignInEngine, string[]> = { 'claude-code': ['auth', 'login'], codex: ['login'], antigravity: [] }

export function loginArgs(engine: SignInEngine): string[] {
  return [...LOGIN_ARGS[engine]]
}

function programFor(engine: SignInEngine, workspace: string | null): string | null {
  if (engine === 'claude-code') return findClaude()?.path ?? null
  return findCli(engine === 'antigravity' ? 'agy' : engine, workspace)?.path ?? null
}

export function openSignIn(engine: SignInEngine, workspace: string | null): boolean {
  const program = programFor(engine, workspace)
  if (!program) return false
  const args = loginArgs(engine)
  const opts = { detached: true, stdio: 'ignore' as const, env: childEnv() }
  if (process.platform === 'win32') {
    // `start "" cmd /k ""<path>" <args>"`: a new console window that stays open.
    spawn(process.env['ComSpec'] ?? 'cmd.exe', ['/d', '/c', `start "" cmd.exe /k ""${program}"${args.length ? ` ${args.join(' ')}` : ''}"`], { ...opts, windowsVerbatimArguments: true }).unref()
  } else if (process.platform === 'darwin') {
    const quoted = program.replace(/(["\\])/g, '\\$1')
    spawn('osascript', ['-e', `tell application "Terminal" to do script "\\"${quoted}\\"${args.length ? ` ${args.join(' ')}` : ''}"`], opts).unref()
  } else {
    spawn('x-terminal-emulator', ['-e', program, ...args], opts).unref()
  }
  return true
}
