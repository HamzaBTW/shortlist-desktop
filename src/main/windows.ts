// The main window, and whether it has been shown yet. A job handed over while the app was closed opens
// only the small second window (main/mini-window.ts); the main window then stays hidden until something
// needs it (Open the app, the small window closing, a second launch, a job that cannot go to the small window).
import type { BrowserWindow } from 'electron'

let main: BrowserWindow | null = null
let shown = false
let heldBack = false

export function setMainWindow(win: BrowserWindow | null): void {
  main = win
  if (!win) {
    shown = false
    heldBack = false
  }
}

export function getMainWindow(): BrowserWindow | null {
  return main && !main.isDestroyed() ? main : null
}

/** The main window should not appear when it finishes loading (only while it has not been shown yet). */
export function holdMainBack(): void {
  if (!shown) heldBack = true
}

/** Called when the main window is ready to be shown for the first time. */
export function showWhenReady(): void {
  if (!heldBack) showMain()
}

/** Brings the main window forward (restored, shown, focused). */
export function showMain(): boolean {
  const win = getMainWindow()
  if (!win) return false
  heldBack = false
  shown = true
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  return true
}

/** True once the main window has been on screen at least once. */
export function mainWasShown(): boolean {
  return shown
}
