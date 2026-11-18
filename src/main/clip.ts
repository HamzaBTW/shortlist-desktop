import { app, clipboard, shell } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { clipOffer, type ClipOffer } from '../shared/clip'

/**
 * A job copied with the browser button, if the clipboard holds one right now.
 * The clipboard is read here, in the main process, and only when the Add a job window asks. What
 * the person copied is never logged or sent on unless it is a valid block (see shared/clip.ts).
 */
export async function readClipOffer(): Promise<ClipOffer | null> {
  let text: string
  try {
    text = await clipboard.readText()
  } catch {
    return null
  }
  return clipOffer(text)
}

/** Where the extension is: next to the app's resources once installed, in the repository in development. */
export function clipperFolder(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(app.getAppPath(), 'extension', 'shortlist-clipper')
}

/** Shows the extension folder in Explorer / Finder so it can be loaded in the browser. */
export function revealClipper(): boolean {
  const dir = clipperFolder()
  const manifest = path.join(dir, 'manifest.json')
  if (!existsSync(manifest)) return false
  shell.showItemInFolder(manifest)
  return true
}
