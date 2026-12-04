import { spawn, type ChildProcess } from 'node:child_process'

/**
 * Ends a program and everything it started. On Windows a program started through cmd.exe or npx
 * leaves grandchildren behind when only the first process is killed, so the whole tree goes
 * (taskkill /T); elsewhere the process group does (the program must be started `detached`).
 */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  } catch {
    // Already gone.
  }
}
