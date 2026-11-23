// Names the browser button and the app's helper agree on. The extension (extension/shortlist-clipper) is plain
// JavaScript and repeats the host name; a test checks the values match.

/** The native messaging host's name. Lower case letters, digits, dots and underscores only. */
export const NATIVE_HOST_NAME = 'io.github.hamzabtw.shortlist'

/**
 * The button's extension ID, fixed by the "key" in its manifest (the ID is derived from that public key).
 * The host manifest's allowed_origins names exactly this one extension, so no other extension can reach the helper.
 * The matching private key was not kept: it is only needed to sign a packaged extension.
 */
export const CLIPPER_EXTENSION_ID = 'aipglfheejfcgkmojbacjmlfkiggkdgn'

/**
 * Where a browser looks for a native messaging host on Windows: one registry value per browser, under the
 * current user only (HKCU, never HKLM, so no administrator rights). Brave reads the Chrome key too; its own
 * key is written as well so it keeps working if that ever changes. Edge is not listed: its entry would be a
 * third place to keep clean, and it can be added when someone asks for it.
 */
export const HOST_REGISTRY_KEYS: readonly string[] = [
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + NATIVE_HOST_NAME,
  'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\' + NATIVE_HOST_NAME
]

/** The host manifest the registry value points to. Names exactly one extension. */
export function hostManifest(batPath: string): Record<string, unknown> {
  return {
    name: NATIVE_HOST_NAME,
    description: 'Passes the job you clicked to the Shortlist app on this computer. Nothing goes over the internet.',
    path: batPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${CLIPPER_EXTENSION_ID}/`]
  }
}

export interface HostLaunch {
  /** The helper script (helper/shortlist-host.ps1). */
  script: string
  /** The app's pipe name (src/shared/handoff.ts), so the helper never has to rebuild it. */
  pipe: string
  /** What to start when the app is not running, and its arguments (a source-folder build needs two). */
  exe: string
  exeArgs: string[]
}

/**
 * The small .bat the browser starts (a host path must be a program; a .bat is the simplest way to start
 * PowerShell with fixed arguments). Returns null if a value could not be quoted safely.
 * "%" is doubled because a batch file expands it even inside quotes; a double quote, a line break or a
 * NUL cannot be put in a quoted value at all, so those refuse.
 */
export function hostBat(launch: HostLaunch): string | null {
  const values = [launch.script, launch.pipe, launch.exe, ...launch.exeArgs]
  if (values.some((v) => /["\r\n\0]/.test(v))) return null
  // The arguments travel as one value split on "|", which a Windows path cannot contain.
  if (launch.exeArgs.some((v) => v.includes('|'))) return null
  const q = (v: string): string => `"${v.replace(/%/g, '%%')}"`
  return [
    '@echo off',
    'chcp 65001 >nul',
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${q(launch.script)} -Pipe ${q(launch.pipe)} -Exe ${q(launch.exe)} -ExeArgs ${q(launch.exeArgs.join('|'))}`,
    ''
  ].join('\r\n')
}
