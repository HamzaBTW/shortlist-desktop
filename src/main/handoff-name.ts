import { app } from 'electron'
import { createHash } from 'node:crypto'
import { userInfo } from 'node:os'
import { handoffName } from '../shared/handoff'

/**
 * The pipe name of this copy of the app. A development build gets its own pipe (scoped by its data folder),
 * so it never takes the installed app's. Used by the pipe server and written into the browser helper's launcher.
 */
export function handoffPipeName(): string {
  const scope = app.isPackaged ? '' : createHash('sha1').update(app.getPath('userData')).digest('hex').slice(0, 10)
  let user = 'user'
  try {
    user = userInfo().username
  } catch {
    // keep the plain name
  }
  return handoffName(user, scope)
}
