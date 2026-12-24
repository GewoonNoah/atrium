import type { Early } from './line'
import { openLine } from './line'
import { refreshKept, startWorker } from './media'
import { chosenComputer, loadSession } from './session'

// A small script of its own next to the app (vite.browser.config.mts), so it shares no variables
// with it. It connects to the computer of last time while the browser still loads and reads the
// app, instead of after that. WebApp.tsx takes over what it made.

function connectEarly(): Early | undefined {
  const session = loadSession()
  const host = chosenComputer()
  if (!session || !host) return undefined
  const line = openLine(session, host)
  line.catch(() => undefined) // whoever takes it over hears why
  return { host, line }
}

try {
  window.atriumEarly = connectEarly()
} catch {
  // Storage is blocked. The app says so.
}
void startWorker().then(refreshKept)
