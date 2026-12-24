// The service worker of Atrium in the browser. Photos, videos and files are on the person's own
// computer. Only the page has the keys to get them, so this passes each request on to the page
// (src/web/media.ts) and streams back what it answers. Those are never kept.
//
// The page itself and its scripts are kept, so that Atrium opens without waiting for the network.
// They are the same for everybody and have nothing of a person in them. Behind an open page this
// fetches the newest version (`refresh`), which the next visit then starts with.
//
// It also shows the notifications that the person turned on for this browser. They come from their
// own Atrium (core/internal/push), sealed for this browser: the push service cannot read them.

const BASE = '/~computer'
/** Files of chats, and those in a mail. */
const FILE = /^\/~computer\/v1\/(media\/|mail\/messages\/[^/]+\/files\/)/
/** Players ask for "everything from here"; they get this much and come back for more. */
const PIECE = 2 << 20
/** The page and its files. src/lib/webUpdate.ts knows this name too. */
const APP = 'atrium-app'
const AT_ONCE = 6

self.addEventListener('install', (event) => {
  void self.skipWaiting()
  // The page itself does not wait for this worker to start. Only some browsers can do this; in
  // the others `kept` below does the same.
  event
    .addRoutes?.([
      { condition: { requestMode: 'navigate', urlPattern: '/' }, source: { cacheName: APP } },
      { condition: { urlPattern: '/assets/*' }, source: { cacheName: APP } },
      { condition: { requestMode: 'navigate' }, source: 'network' },
    ])
    .catch(() => undefined)
})
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('message', (event) => {
  if (event.data?.type === 'claim') event.waitUntil(self.clients.claim())
  if (event.data?.type === 'refresh')
    event.waitUntil(refresh(String(event.data.language)).catch(() => undefined))
})

let refreshing = Promise.resolve()

/** One at a time, also with more tabs. When it fails, what was kept stays as it was. */
function refresh(language) {
  const next = refreshing.then(() => keepNewest(language))
  refreshing = next.catch(() => undefined)
  return next
}

async function keepNewest(language) {
  const page = await fetch('/', { cache: 'no-cache' })
  if (!page.ok || page.redirected) return
  const list = listIn(await page.clone().text())
  if (!list) return
  const cache = await caches.open(APP)
  const wanted = await filesIn(cache, list, language)
  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname))
  const missing = wanted.filter((file) => !have.has(file))
  const work = async () => {
    for (let file = missing.shift(); file; file = missing.shift()) await add(cache, file)
  }
  await Promise.all(Array.from({ length: AT_ONCE }, work))

  // A page that is open now still needs the files of its own version.
  const before = await cache.match('/')
  const old = before && listIn(await before.text())
  const keep = new Set(['/', ...wanted, ...(old ? await filesIn(cache, old, language) : [])])
  // Last, so that the page is never there without its files.
  await cache.put('/', page)
  for (const file of have) if (!keep.has(file)) await cache.delete(file)
}

/** The address of the list of files that the build made (vite.browser.config.mts). */
const listIn = (html) =>
  /<meta name="atrium-files" content="(\/assets\/files-\w+\.json)"/.exec(html)?.[1]

async function filesIn(cache, list, language) {
  const files = await (await cache.match(list).then((r) => r ?? add(cache, list))).json()
  return [list, ...[...files.all, ...(files[language] ?? [])].map((file) => `/${file}`)]
}

async function add(cache, file) {
  const response = await fetch(file)
  if (!response.ok) throw new Error(`${file} is not there`)
  await cache.put(file, response.clone())
  return response
}

/** What was kept, or else the network. */
async function kept(request) {
  const found = await caches
    .match(request, { cacheName: APP, ignoreVary: true })
    .catch(() => undefined)
  return found ?? fetch(request)
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== location.origin) return
  const { method, mode } = event.request
  const app = url.pathname.startsWith('/assets/') || (mode === 'navigate' && url.pathname === '/')
  if (app && method === 'GET') return event.respondWith(kept(event.request))
  if (!FILE.test(url.pathname)) return
  event.respondWith(method === 'GET' ? media(event, url) : new Response(null, { status: 405 }))
})

self.addEventListener('push', (event) => event.waitUntil(notify(event)))

async function notify(event) {
  let note = {}
  try {
    note = event.data?.json() ?? {}
  } catch {
    // Something else than Atrium sent it. A browser wants to see a notification all the same.
  }
  const open = await self.clients.matchAll({ type: 'window' })
  // Whoever is looking at Atrium sees the message there. Safari takes the permission away from a
  // page that gets something and shows nothing, so there it is always shown.
  const safari = /^((?!chrome|android|firefox).)*safari/i.test(self.navigator.userAgent)
  if (!safari && open.some((c) => c.focused && c.visibilityState === 'visible')) return
  const chat = typeof note.chat === 'string' ? note.chat : ''
  await self.registration.showNotification(String(note.title || 'Atrium'), {
    body: String(note.body || 'New message'),
    // One for each chat: a newer message takes the place of the one before, and does make a sound.
    tag: chat || 'atrium',
    renotify: true,
    data: { chat },
  })
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(openChat(event.notification.data?.chat ?? ''))
})

async function openChat(chat) {
  const [client] = await self.clients.matchAll({ type: 'window' })
  if (!client) return self.clients.openWindow(chat ? `/#chat=${encodeURIComponent(chat)}` : '/')
  client.postMessage({ type: 'open-chat', chat })
  return client.focus()
}

function piece(range) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(range ?? '')
  if (!m) return range
  const from = Number(m[1])
  const to = m[2] ? Math.min(Number(m[2]), from + PIECE - 1) : from + PIECE - 1
  return `bytes=${from}-${to}`
}

async function page(event) {
  const asking = event.clientId && (await self.clients.get(event.clientId))
  return asking || (await self.clients.matchAll({ type: 'window' }))[0]
}

async function media(event, url) {
  const client = await page(event)
  if (!client) return new Response(null, { status: 404 })
  const { port1: port, port2 } = new MessageChannel()
  return new Promise((resolve) => {
    let body = null
    let answered = false
    const fail = () => {
      if (answered) body?.error(new Error('The computer is gone'))
      else resolve(new Response(null, { status: 504 }))
      answered = true
      port.close()
    }
    // A page that is closing does not answer any more.
    const timer = setTimeout(fail, 60_000)
    port.onmessage = ({ data: m }) => {
      if (m.status) {
        clearTimeout(timer)
        answered = true
        const headers = new Headers(m.headers)
        // These files come from strangers: whatever they are, they may not run here.
        headers.set('Content-Security-Policy', "default-src 'none'; sandbox")
        headers.set('X-Content-Type-Options', 'nosniff')
        headers.set('Cache-Control', 'no-store')
        const stream = new ReadableStream({
          start: (c) => void (body = c),
          cancel: () => port.postMessage('stop'),
        })
        const empty = m.status === 204 || m.status === 304
        resolve(new Response(empty ? null : stream, { status: m.status, headers }))
      } else if (m.data) body?.enqueue(m.data)
      else if (m.end) {
        body?.close()
        port.close()
      } else if (m.failed) {
        clearTimeout(timer)
        fail()
      }
    }
    client.postMessage(
      {
        type: 'media',
        path: url.pathname.slice(BASE.length) + url.search,
        range: piece(event.request.headers.get('Range')),
      },
      [port2],
    )
  })
}
