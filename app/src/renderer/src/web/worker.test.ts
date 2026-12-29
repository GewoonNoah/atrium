import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// sw.js runs in the browser by itself, so it is read here as it is.
const code = readFileSync(new URL('../../web-public/sw.js', import.meta.url), 'utf8')
const showNotification = vi.fn(async () => undefined)
const CHROME = 'Mozilla/5.0 Chrome/140.0 Safari/537.36'
const SAFARI = 'Mozilla/5.0 (iPhone) Version/26.0 Safari/605.1.15'

/** A page. `answer` undefined is one that does not know the question, or sleeps. */
const page = (answer?: boolean, focused = true) => ({
  url: 'https://atrium.example/',
  focused,
  visibilityState: 'visible',
  postMessage: (_: unknown, [port]: MessagePort[]) =>
    answer === undefined ? undefined : port?.postMessage(answer),
})

async function push(clients: unknown[], userAgent = CHROME): Promise<void> {
  const on = new Map<string, (event: unknown) => void>()
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => on.set(type, fn),
    navigator: { userAgent },
    clients: { matchAll: async () => clients },
    registration: { showNotification, getNotifications: async () => [] },
  }
  const caches = { match: async () => undefined }
  runInNewContext(code, { self, caches, URL, MessageChannel, setTimeout, clearTimeout })
  let done: Promise<void> | undefined
  on.get('push')?.({
    data: { json: () => ({ title: 'Sanne', body: 'Hi', chat: 'c1' }) },
    waitUntil: (p: Promise<void>) => (done = p),
  })
  await done
}

describe('a push message while Atrium is open', () => {
  beforeEach(() => showNotification.mockClear())

  it.each<[string, unknown[], number]>([
    ['nobody has it open', [], 1],
    ['somebody is busy in it', [page(true)], 0],
    ['it has the keys, but the mouse is on another screen', [page(false)], 1],
    ['somebody is busy in one of two tabs', [page(false, false), page(true)], 0],
    ['an older page in front does not answer', [page()], 0],
    ['an older page behind another does not answer', [page(undefined, false)], 1],
  ])('%s', async (_, clients, times) => {
    await push(clients)
    expect(showNotification).toHaveBeenCalledTimes(times)
  })

  it('always shows something in Safari, which takes the permission away otherwise', async () => {
    await push([page(true)], SAFARI)
    expect(showNotification).toHaveBeenCalledOnce()
  })
})
