import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MINI_FRAME } from '../../../shared/mini'

// The compact window is a second window of the app. These screens draw into it (a React portal), so it
// shows the very same jobs and runs as the main window: there is nothing to keep in step. The main process
// allows exactly this one window.open (main/mini-window.ts).

let child: Window | null = null

const STYLES = 'link[rel="stylesheet"], style'

/** Gives the new window the app's styles and theme, and an empty container to draw into. */
async function prepare(win: Window): Promise<{ root: HTMLElement; stop: () => void }> {
  const doc = win.document
  doc.title = document.title
  const copyAttributes = (): void => {
    for (const a of Array.from(document.documentElement.attributes)) doc.documentElement.setAttribute(a.name, a.value)
  }
  copyAttributes()
  const watcher = new MutationObserver(copyAttributes)
  watcher.observe(document.documentElement, { attributes: true })
  doc.head.querySelectorAll(STYLES).forEach((n) => n.remove())
  const loading: Promise<void>[] = []
  document.head.querySelectorAll(STYLES).forEach((n) => {
    const copy = doc.importNode(n, true) as HTMLElement
    if (copy.tagName === 'LINK') {
      loading.push(
        new Promise<void>((done) => {
          copy.addEventListener('load', () => done())
          copy.addEventListener('error', () => done())
        })
      )
    }
    doc.head.appendChild(copy)
  })
  // Styles first, so the window never shows unstyled text; a slow one does not hold it for long.
  await Promise.race([Promise.all(loading), new Promise((done) => window.setTimeout(done, 1500))])
  doc.body.replaceChildren()
  const root = doc.createElement('div')
  root.id = 'mini-root'
  doc.body.appendChild(root)
  return { root, stop: () => watcher.disconnect() }
}

/**
 * While open, the compact window exists and children are drawn in it. onClosed is called when the person
 * closes it with the window's own close button (the app's Close button just stops rendering it).
 * If the window cannot be opened, onClosed is called too and the main window is brought forward.
 */
export function MiniHost({ open, onClosed, children }: { open: boolean; onClosed: () => void; children: ReactNode }): ReactNode {
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const wanted = useRef(open)
  wanted.current = open
  const closed = useRef(onClosed)
  closed.current = onClosed

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const win = child && !child.closed ? child : window.open('about:blank', MINI_FRAME)
    if (!win) {
      void window.shortlist.showMainWindow()
      closed.current()
      return
    }
    child = win
    const gone = (): void => {
      if (!cancelled) closed.current()
    }
    win.addEventListener('pagehide', gone)
    let stop = (): void => {}
    void prepare(win).then((made) => {
      stop = made.stop
      if (cancelled) made.stop()
      else setRoot(made.root)
    })
    return () => {
      cancelled = true
      win.removeEventListener('pagehide', gone)
      stop()
      setRoot(null)
      // Closed one tick later: React may run this cleanup and the effect again straight away (development).
      window.setTimeout(() => {
        if (!wanted.current && !win.closed) win.close()
        if (win.closed && child === win) child = null
      }, 0)
    }
  }, [open])

  return root ? createPortal(children, root) : null
}
