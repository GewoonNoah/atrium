import type { Early } from './line'
import { openLine } from './line'
import { refreshKept, startWorker } from './media'
import { painted } from './painted'
import { showPicture } from './picture'
import { chosenComputer, isMoving, loadSession, type WebSession } from './session'

// A small script of its own next to the app (vite.browser.config.mts), so it shares no variables
// with it. It shows the chat list of last time, and connects to the computer of last time while the
// browser still loads and reads the app, instead of after that. WebApp.tsx takes over what it made.

function connectEarly(session: WebSession, host: string): Early {
  const line = openLine(session, host, painted())
  line.catch(() => undefined) // whoever takes it over hears why
  return { host, line }
}

try {
  const session = loadSession()
  const host = chosenComputer()
  if (session && host && !isMoving()) {
    // First, because its trips to the server go on while the list is drawn.
    window.atriumEarly = connectEarly(session, host)
    showPicture(session, host)
  }
} catch {
  // Storage is blocked. The app says so.
}
void startWorker().then(refreshKept)
