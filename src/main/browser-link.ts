// Lets the browser button start Shortlist and hand it the job (Windows). Only while the person has the
// Settings switch on; turning it off removes everything this file added.
//
// What is added, all under the current user (no administrator rights):
//   - <app data>/browser-link/<host name>.json   the native messaging host manifest (names one extension)
//   - <app data>/browser-link/shortlist-host.bat starts the PowerShell helper with fixed arguments
//   - one registry value per browser (HOST_REGISTRY_KEYS) pointing at the manifest
// The helper script itself ships with the app (resources/helper, or ./helper in a source folder).

import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { HOST_REGISTRY_KEYS, NATIVE_HOST_NAME, hostBat, hostManifest } from '../shared/native-host'
import { handoffPipeName } from './handoff-name'

export const browserLinkAvailable = process.platform === 'win32'

const dir = (): string => path.join(app.getPath('userData'), 'browser-link')
const manifestPath = (): string => path.join(dir(), `${NATIVE_HOST_NAME}.json`)
const batPath = (): string => path.join(dir(), 'shortlist-host.bat')
const scriptPath = (): string =>
  app.isPackaged ? path.join(process.resourcesPath, 'helper', 'shortlist-host.ps1') : path.join(app.getAppPath(), 'helper', 'shortlist-host.ps1')

function reg(args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true, timeout: 10000 }, (error, stdout) => resolve({ ok: !error, out: String(stdout ?? '') }))
  })
}

/** Is the entry there for every browser we write, and does it point at our manifest? */
export async function browserLinkRegistered(): Promise<boolean> {
  if (!browserLinkAvailable) return false
  for (const key of HOST_REGISTRY_KEYS) {
    const r = await reg(['query', key, '/ve'])
    if (!r.ok || !r.out.toLowerCase().includes(manifestPath().toLowerCase())) return false
  }
  return true
}

async function turnOn(): Promise<boolean> {
  const script = scriptPath()
  if (!existsSync(script)) return false
  // A packaged app starts itself; a source-folder build is electron.exe plus the folder and its data folder
  // (the data folder decides the pipe name, so the copy that gets started must use the same one).
  const bat = hostBat({ script, pipe: handoffPipeName(), exe: process.execPath, exeArgs: app.isPackaged ? [] : [app.getAppPath(), `--user-data-dir=${app.getPath('userData')}`] })
  if (bat === null) return false
  try {
    mkdirSync(dir(), { recursive: true })
    writeFileSync(batPath(), bat, 'utf8')
    writeFileSync(manifestPath(), JSON.stringify(hostManifest(batPath()), null, 2), 'utf8')
  } catch {
    return false
  }
  for (const key of HOST_REGISTRY_KEYS) {
    // /ve sets the key's real (Default) value, which is what the browser reads.
    const r = await reg(['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath(), '/f'])
    if (!r.ok) {
      await turnOff()
      return false
    }
  }
  return true
}

async function turnOff(): Promise<boolean> {
  let ok = true
  for (const key of HOST_REGISTRY_KEYS) {
    const exists = (await reg(['query', key])).ok
    if (exists && !(await reg(['delete', key, '/f'])).ok) ok = false
  }
  try {
    rmSync(dir(), { recursive: true, force: true })
  } catch {
    ok = false
  }
  return ok
}

/**
 * Brings the machine in line with the switch. On: (re)writes the files and entries, which also repairs the
 * paths if the app was moved or reinstalled. Off: removes them. Returns whether the wanted state is in place.
 */
export async function applyBrowserLink(on: boolean): Promise<boolean> {
  if (!browserLinkAvailable) return !on
  return on ? turnOn() : turnOff()
}
