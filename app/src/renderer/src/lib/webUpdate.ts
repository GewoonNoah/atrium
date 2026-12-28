import { create } from 'zustand'
import { useStore } from '@/store'
import type { View } from '@/store/types'
import { AWAY_MS, busyNow } from './busy'
import { isPane } from './page'
import { flushPanes, splitHost } from './split'
import { isWebVersion } from './web'

/**
 * Updates of the browser version. The sync server gives the newest page, but a page on the home
 * screen of a phone can stay open for days. Its other files are gone from the server by then, so it
 * looks now and then whether it is still the newest.
 */

export interface Build {
  /** Changes with every file of the page. */
  id: string
  /** When it was made. */
  at: number
}

interface WebUpdate {
  status: 'idle' | 'checking' | 'current' | 'ready' | 'error'
  next: Build | null
  /** Found while the page opened: the next visit starts with it by itself, so nobody is asked. */
  quiet: boolean
}

const EVERY = 30 * 60_000
/** Coming back to the page looks again after this. */
const AFTER = 2 * 60_000
/** Time for what was held back to leave. */
const LEAVE_MS = 800
const REOPEN = 'atrium.web.reopen'
/** How often to look whether nobody is there, while a new version waits. */
const AWAY_EVERY = 30_000
/** The version this tab started again for by itself. */
const TRIED = 'atrium.web.tried'
const USED = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const
/** Where the service worker keeps the page (web-public/sw.js). */
const KEPT = 'atrium-app'

/** The build that a page says it is (vite.browser.config.mts). */
export function readBuild(html: string): Build | null {
  const [, id, at] = /<meta name="atrium-build" content="([\w-]+) (\d+)"/.exec(html) ?? []
  return id ? { id, at: Number(at) } : null
}

export const ownBuild: Build | null = isWebVersion ? readBuild(document.head.innerHTML) : null

export const useWebUpdate = create<WebUpdate>()(() => ({
  status: 'idle',
  next: null,
  quiet: false,
}))

let busy: Promise<void> | null = null
let last = 0

async function look(quiet: boolean): Promise<void> {
  const { next } = useWebUpdate.getState()
  useWebUpdate.setState({ status: 'checking' })
  try {
    const response = await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
    const found = response.ok ? readBuild(await response.text()) : null
    if (!found) throw new Error('No version')
    last = Date.now()
    const newer = found.id !== ownBuild?.id
    useWebUpdate.setState({
      status: newer ? 'ready' : 'current',
      next: newer ? found : null,
      quiet,
    })
  } catch {
    useWebUpdate.setState({ status: next ? 'ready' : 'error' })
  }
}

export function checkWebUpdate(quiet = false): Promise<void> {
  if (!ownBuild) {
    useWebUpdate.setState({ status: 'error' }) // the desktop app, which updates itself
    return Promise.resolve()
  }
  return (busy ??= look(quiet).finally(() => (busy = null)))
}

/**
 * Nobody has to press "Update now": once nobody touched the page for a while it starts again by
 * itself. Once for each version: a server that still gives the old page must not keep it going.
 */
export function updateWhenAway(): () => void {
  let used = Date.now()
  const use = (): void => void (used = Date.now())
  const timer = setInterval(() => {
    const { next } = useWebUpdate.getState()
    if (!next || Date.now() - used < AWAY_MS || busyNow()) return
    if (!navigator.onLine || sessionStorage.getItem(TRIED) === next.id) return
    sessionStorage.setItem(TRIED, next.id)
    void reloadPage()
  }, AWAY_EVERY)
  for (const type of USED) window.addEventListener(type, use, { capture: true, passive: true })
  document.addEventListener('visibilitychange', use)
  return () => {
    clearInterval(timer)
    for (const type of USED) window.removeEventListener(type, use, { capture: true })
    document.removeEventListener('visibilitychange', use)
  }
}

/** Looks now and then, and when somebody comes back to the page. */
export function watchWebUpdate(): () => void {
  const check = (): void => void checkWebUpdate()
  const back = (): void => {
    if (document.visibilityState === 'visible' && Date.now() - last > AFTER) check()
  }
  void checkWebUpdate(true)
  const timer = setInterval(check, EVERY)
  document.addEventListener('visibilitychange', back)
  // A part of this page is not on the server any more, which is how an update often shows.
  window.addEventListener('vite:preloadError', check)
  const stop = updateWhenAway()
  return () => {
    stop()
    clearInterval(timer)
    document.removeEventListener('visibilitychange', back)
    window.removeEventListener('vite:preloadError', check)
  }
}

/** The browser opens the page it kept. Unless that is the newest one, it has to ask the server. */
async function dropOldPage(): Promise<void> {
  try {
    const cache = await caches.open(KEPT)
    const page = await cache.match('/')
    const { next } = useWebUpdate.getState()
    if (page && readBuild(await page.text())?.id !== next?.id) await cache.delete('/')
  } catch {
    // Nothing is kept in this browser.
  }
}

/** Starts the page again, which is the newest one then, and comes back to the same place. */
export async function reloadPage(): Promise<void> {
  if (isPane) return void splitHost()?.reload()
  flushPanes()
  const { view, settingsSection } = useStore.getState()
  sessionStorage.setItem(REOPEN, JSON.stringify({ view, settingsSection }))
  // Drafts and held messages go now. A phone does not send this event by itself.
  window.dispatchEvent(new Event('beforeunload'))
  await Promise.all([dropOldPage(), new Promise((done) => setTimeout(done, LEAVE_MS))])
  location.reload()
}

/** Opens what was open before the page started again. */
export function reopen(): void {
  if (isPane) return // that is about the page around it
  const kept = sessionStorage.getItem(REOPEN)
  sessionStorage.removeItem(REOPEN)
  if (!kept) return
  const { view, settingsSection } = JSON.parse(kept) as { view: View; settingsSection: never }
  useStore.setState({ view, settingsSection })
}
