import { app } from 'electron'
import path from 'node:path'
import { Store } from './store'

let store: Store | null = null

/** The app's one SQLite store (saved jobs, picks, built-in engine sessions). */
export function appStore(): Store {
  store ??= new Store(path.join(app.getPath('userData'), 'shortlist.db'))
  return store
}

export function closeAppStore(): void {
  store?.close()
  store = null
}
