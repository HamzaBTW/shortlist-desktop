import { screen, type BrowserWindow, type Rectangle } from 'electron'
import { MINI_SIZE, type WindowMode } from '../shared/mini'

// The compact window is the same window made small and kept on top, so the jobs and runs the
// screens follow stay in one place. It sits in the corner of the screen the window is on.
let saved: { bounds: Rectangle; min: [number, number]; maximized: boolean } | null = null

/** show: false makes the window small without showing it (it is shown later, when its first screen is ready). */
export function applyWindowMode(win: BrowserWindow | null, mode: WindowMode, opts: { show?: boolean } = {}): boolean {
  if (!win || win.isDestroyed()) return false
  if (mode === 'mini') {
    if (!saved) saved = { bounds: win.getBounds(), min: win.getMinimumSize() as [number, number], maximized: win.isMaximized() }
    if (win.isMaximized()) win.unmaximize()
    if (win.isFullScreen()) win.setFullScreen(false)
    win.setMinimumSize(MINI_SIZE.minWidth, MINI_SIZE.minHeight)
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    const gap = 16
    win.setBounds({
      width: MINI_SIZE.width,
      height: Math.min(MINI_SIZE.height, area.height - 2 * gap),
      x: area.x + area.width - MINI_SIZE.width - gap,
      y: area.y + Math.max(gap, area.height - Math.min(MINI_SIZE.height, area.height - 2 * gap) - gap)
    })
    win.setAlwaysOnTop(true, 'floating')
    if (win.isMinimized()) win.restore()
    if (opts.show !== false) win.showInactive()
    return true
  }
  win.setAlwaysOnTop(false)
  if (saved) {
    win.setMinimumSize(saved.min[0], saved.min[1])
    win.setBounds(saved.bounds)
    if (saved.maximized) win.maximize()
    saved = null
  }
  return true
}
