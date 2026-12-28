import type { Tunnel } from './tunnel'

/** Where the page finds photos, videos and files. sw.js answers this address. */
export const MEDIA_BASE = '/~computer'

/** Files of chats, and those in a mail. */
export const FILE = /^\/v1\/(media\/|mail\/messages\/[^/]+\/files\/)/

interface MediaRequest {
  type: 'media'
  path: string
  range: string | null
}

/**
 * An <img> or <video> cannot use the tunnel by itself. A service worker takes those requests
 * and asks this page, which has the keys, for the bytes. The worker keeps nothing.
 */
export async function serveMedia(
  tunnelFor: (path: string) => Tunnel,
  /** Where a file can be as well. */
  beside: () => Tunnel | null = () => null,
): Promise<void> {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  if (!workers) return // photos stay empty, everything else works
  workers.addEventListener('message', (e: MessageEvent<MediaRequest>) => {
    const port = e.ports[0]
    if (e.data?.type !== 'media' || !port || !FILE.test(e.data.path)) return
    const stop = new AbortController()
    port.onmessage = () => stop.abort()
    void answer(tunnelFor(e.data.path), beside(), e.data, port, stop.signal)
  })
  workers.startMessages()
  await startWorker()
}

let starting: Promise<void> | null = null

/** Resolves when the worker takes the requests of this page. Early, so nobody waits for it later. */
export const startWorker = (): Promise<void> => (starting ??= start())

/** The chats go first on a slow line; what this fetches is for the next visit. */
const REFRESH_AFTER = 3000

/** Lets the worker keep the newest version of the page. Not in the app, so a broken one heals too. */
export function refreshKept(): void {
  setTimeout(() => {
    const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
    void workers?.ready.then(({ active }) =>
      active?.postMessage({ type: 'refresh', language: document.documentElement.lang }),
    )
  }, REFRESH_AFTER)
}

async function start(): Promise<void> {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  if (!workers) return
  try {
    const registered = workers.register('/sw.js')
    if (workers.controller) return void registered.catch(() => undefined) // it looks for a newer one
    await registered
    const { active } = await workers.ready
    if (workers.controller) return
    // The first visit, or a reload that went around the worker.
    await new Promise<void>((resolve) => {
      workers.addEventListener('controllerchange', () => resolve(), { once: true })
      active?.postMessage({ type: 'claim' })
      setTimeout(resolve, 3000)
    })
  } catch (error) {
    console.error('Photos and videos will not load', error)
  }
}

async function answer(
  tunnel: Tunnel,
  other: Tunnel | null,
  { path, range }: MediaRequest,
  port: MessagePort,
  signal: AbortSignal,
): Promise<void> {
  try {
    const headers: Record<string, string> = range ? { Range: range } : {}
    const init = { method: 'GET', headers, signal }
    let res = await tunnel.fetch(path, init)
    if (res.status === 404 && other && other !== tunnel) res = await other.fetch(path, init)
    port.postMessage({ status: res.status, headers: [...res.headers] })
    const reader = res.body?.getReader()
    for (;;) {
      const next = await reader?.read()
      if (!next || next.done) break
      port.postMessage({ data: next.value }, [next.value.buffer])
    }
    port.postMessage({ end: true })
  } catch {
    port.postMessage({ failed: true })
  }
}
