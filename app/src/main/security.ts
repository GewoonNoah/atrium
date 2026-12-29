import { session, shell, type WebContents } from 'electron'
import { buildCsp } from '../shared/csp'
import { isTrustedPage } from './util/urls'

/** Writing to the clipboard; reading it is another permission. */
const COPY = 'clipboard-sanitized-write'
const ALLOWED = new Set([COPY, 'media', 'display-capture'])

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

export function openExternalSafely(url: string): void {
  try {
    if (EXTERNAL_PROTOCOLS.has(new URL(url).protocol)) void shell.openExternal(url)
  } catch {
    // Ignore malformed URLs.
  }
}

/**
 * Blocks navigation away from the app and sends window.open targets to the browser. The app's own
 * pages stay allowed: a reload is a navigation to the same page, and blocking it half way would
 * cancel the load in flight and leave the window blank.
 */
export function lockDownNavigation(contents: WebContents, ownOrigins: string[]): void {
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (isTrustedPage(url, ownOrigins)) return
    event.preventDefault()
    openExternalSafely(url)
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

/**
 * Default session: everything is denied except, for the app's own pages, the microphone (voice
 * messages, calls), the camera (video calls), a screen that the person picks to share in a call
 * (shareScreen.ts) and putting text or an image on the clipboard. Where the computer is only counts
 * right after the person allowed that (whereAmI.ts). Reading the clipboard stays denied.
 * In dev, Vite serves the page, so add the CSP here.
 */
export function hardenDefaultSession(
  dev: boolean,
  ownOrigins: string[],
  mayLocate: () => boolean,
): void {
  const ses = session.defaultSession
  const own = (url: string): boolean => isTrustedPage(url, ownOrigins)
  const allowed = (permission: string): boolean =>
    ALLOWED.has(permission) || (permission === 'geolocation' && mayLocate())
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(own(details.requestingUrl) && allowed(permission))
  })
  ses.setPermissionCheckHandler(
    (_wc, permission, origin, details) =>
      own(details.requestingUrl || origin) && allowed(permission),
  )
  if (!dev) return
  ses.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [buildCsp(true)],
      },
    })
  })
}
