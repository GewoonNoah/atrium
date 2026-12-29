import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// sw.js runs in the browser by itself, so it is read here as it is.
const code = readFileSync(new URL('../../web-public/sw.js', import.meta.url), 'utf8')
const showNotification = vi.fn(async () => undefined)
const openWindow = vi.fn(async () => undefined)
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

interface Shown {
  tag: string
  close: () => void
}

async function push(
  clients: unknown[],
  userAgent = CHROME,
  note: object = { title: 'Sanne', body: 'Hi', chat: 'c1' },
  there: Shown[] = [],
): Promise<(type: string, event: object) => void> {
  const on = new Map<string, (event: unknown) => void>()
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => on.set(type, fn),
    navigator: { userAgent },
    clients: { matchAll: async () => clients, openWindow },
    registration: { showNotification, getNotifications: async () => there },
  }
  const caches = { match: async () => undefined }
  runInNewContext(code, { self, caches, URL, MessageChannel, setTimeout, clearTimeout })
  let done: Promise<void> | undefined
  on.get('push')?.({
    data: { json: () => note },
    waitUntil: (p: Promise<void>) => (done = p),
  })
  await done
  return (type, event) => on.get(type)?.(event)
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

describe('the messages of a chat', () => {
  beforeEach(() => showNotification.mockClear())

  it('have a place each, and one for the chat with an older Atrium', async () => {
    for (const message of ['m1', 'm2', undefined])
      await push([], CHROME, { title: 'Sanne', body: 'Hi', chat: 'c1', message })
    const tags = showNotification.mock.calls.map(
      (call) => (call as unknown as [string, Shown])[1].tag,
    )
    expect(tags).toEqual(['c1#m1', 'c1#m2', 'c1'])
  })

  it('all go away once it was read', async () => {
    vi.useFakeTimers()
    const there = ['c1', 'c1#m1', 'c1#m2', 'c10#m1', 'mail:1'].map((tag) => ({
      tag,
      close: vi.fn(),
    }))
    await push([], CHROME, { chat: 'c1', read: true }, there)
    vi.advanceTimersByTime(1000)
    vi.useRealTimers()
    expect(there.map((n) => n.close.mock.calls.length)).toEqual([1, 1, 1, 0, 0])
    expect(showNotification).not.toHaveBeenCalled()
  })
})

it('tells of an event, with a button for the meeting', async () => {
  showNotification.mockClear()
  const join = 'https://meet.example.com/x'
  const note = {
    title: 'Stand-up',
    body: '09:00',
    event: 'event:a b',
    join,
    join_word: 'Deelnemen',
  }
  const send = await push([], CHROME, note)
  const [title, shown] = showNotification.mock.calls[0] as unknown as [string, { data: object }]
  expect(title).toBe('Stand-up')
  expect(shown).toMatchObject({
    tag: 'event:a b',
    actions: [{ action: 'join', title: 'Deelnemen' }],
    data: { event: 'event:a b', join },
  })
  const click = async (action: string): Promise<unknown> => {
    openWindow.mockClear()
    let done: Promise<unknown> | undefined
    const waitUntil = (p: Promise<unknown>) => (done = p)
    send('notificationclick', {
      action,
      notification: { close: () => undefined, data: shown.data },
      waitUntil,
    })
    await done
    return openWindow.mock.calls[0]
  }
  expect(await click('')).toEqual(['/#open=event%3Aa%20b'])
  expect(await click('join')).toEqual([join])
})

it('takes only https for a meeting', async () => {
  showNotification.mockClear()
  await push([], CHROME, { title: 'Stand-up', event: 'event:a', join: 'javascript:alert(1)' })
  expect(showNotification.mock.calls[0]?.at(1)).not.toHaveProperty('actions')
})
