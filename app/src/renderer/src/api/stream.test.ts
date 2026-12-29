import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StreamStatus } from './client'
import { openReconnectingStream } from './stream'
import type { StreamEvent } from './types'

class FakeSocket {
  static all: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((m: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  closeCalls = 0
  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }
  close(): void {
    this.closeCalls += 1
    this.onclose?.()
  }
  open(): void {
    this.onopen?.()
  }
  send(event: unknown): void {
    this.onmessage?.({ data: typeof event === 'string' ? event : JSON.stringify(event) })
  }
  drop(): void {
    this.onclose?.()
  }
}

const last = (): FakeSocket => FakeSocket.all.at(-1) as FakeSocket
const ev = (seq: number, type = 'message.upserted', data: unknown = {}): StreamEvent => ({
  seq,
  type,
  data,
})

let events: StreamEvent[]
let statuses: StreamStatus[]
let urls: Array<number | undefined>

function start() {
  return openReconnectingStream(
    (seq) => {
      urls.push(seq)
      return `ws://core/v1/stream?since=${seq ?? ''}`
    },
    { onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s) },
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  FakeSocket.all = []
  events = []
  statuses = []
  urls = []
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('openReconnectingStream', () => {
  it('connects without a cursor and reports connecting, then open', () => {
    start()
    expect(urls).toEqual([undefined])
    expect(statuses).toEqual(['connecting'])
    last().open()
    expect(statuses).toEqual(['connecting', 'open'])
  })

  it('hands every event to the handler, in order', () => {
    start()
    last().open()
    last().send(ev(1))
    last().send(ev(2, 'chat.updated'))
    expect(events.map((e) => e.seq)).toEqual([1, 2])
  })

  it('resumes from the last seen sequence number after a drop', () => {
    start()
    last().open()
    for (const n of [1, 2, 3]) last().send(ev(n))
    last().drop()
    expect(statuses.at(-1)).toBe('closed')
    vi.advanceTimersByTime(499)
    expect(FakeSocket.all).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.all).toHaveLength(2)
    expect(urls).toEqual([undefined, 3])
    expect(last().url).toContain('since=3')
  })

  it('replayed events after a reconnect reach the handler and move the cursor on', () => {
    start()
    last().open()
    last().send(ev(1))
    last().drop()
    vi.advanceTimersByTime(500)
    last().open()
    last().send(ev(2))
    last().send(ev(3))
    last().drop()
    vi.advanceTimersByTime(500)
    expect(urls).toEqual([undefined, 1, 3])
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3])
  })

  it('a hello does not move the cursor back when the core can replay', () => {
    start()
    last().open()
    last().send(ev(10))
    last().drop()
    vi.advanceTimersByTime(500)
    last().open()
    last().send(ev(2, 'hello', { resync: false }))
    last().drop()
    vi.advanceTimersByTime(500)
    expect(urls.at(-1)).toBe(10)
    // The hello still reaches the handler.
    expect(events.some((e) => e.type === 'hello')).toBe(true)
  })

  it('a hello with resync moves the cursor, because older events are gone', () => {
    start()
    last().open()
    last().send(ev(10))
    last().drop()
    vi.advanceTimersByTime(500)
    last().open()
    last().send(ev(2, 'hello', { resync: true }))
    last().drop()
    vi.advanceTimersByTime(500)
    expect(urls.at(-1)).toBe(2)
  })

  it('the first hello sets the cursor', () => {
    start()
    last().open()
    last().send(ev(7, 'hello', { resync: false }))
    last().drop()
    vi.advanceTimersByTime(500)
    expect(urls.at(-1)).toBe(7)
  })

  it('waits longer after each failure, up to four seconds, and starts over after a success', () => {
    start()
    const delays = [500, 1000, 2000, 4000, 4000, 4000]
    for (const delay of delays) {
      const count = FakeSocket.all.length
      last().drop()
      vi.advanceTimersByTime(delay - 1)
      expect(FakeSocket.all).toHaveLength(count)
      vi.advanceTimersByTime(1)
      expect(FakeSocket.all).toHaveLength(count + 1)
    }
    last().open()
    last().drop()
    vi.advanceTimersByTime(499)
    const before = FakeSocket.all.length
    vi.advanceTimersByTime(1)
    expect(FakeSocket.all).toHaveLength(before + 1)
  })

  it('an error closes the socket, which schedules a reconnect', () => {
    start()
    last().onerror?.()
    expect(last().closeCalls).toBe(1)
    vi.advanceTimersByTime(500)
    expect(FakeSocket.all).toHaveLength(2)
  })

  it('close stops everything: no reconnect, no more status', () => {
    const handle = start()
    last().open()
    last().drop()
    handle.close()
    const seen = statuses.length
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all).toHaveLength(1)
    expect(statuses).toHaveLength(seen)
  })

  it('close on a live socket closes it and does not reconnect', () => {
    const handle = start()
    last().open()
    handle.close()
    expect(last().closeCalls).toBe(1)
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.all).toHaveLength(1)
    expect(statuses.at(-1)).toBe('open')
  })

  it('ignores frames that are not JSON', () => {
    start()
    last().open()
    last().send('not json')
    last().send('')
    last().send(ev(1))
    expect(events.map((e) => e.seq)).toEqual([1])
  })

  it('a frame without a numeric seq is delivered but does not set the cursor', () => {
    start()
    last().open()
    last().send({ type: 'typing', data: {} })
    last().drop()
    vi.advanceTimersByTime(500)
    expect(urls).toEqual([undefined, undefined])
    expect(events).toHaveLength(1)
  })
})

describe('a URL that needs a ticket', () => {
  it('asks for a new one on every connection and retries when it cannot get one', async () => {
    let tickets = 0
    const handle = openReconnectingStream(
      async () => {
        tickets += 1
        if (tickets === 1) throw new Error('core not ready')
        return `ws://core/v1/stream?ticket=t${tickets}`
      },
      { onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s) },
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(FakeSocket.all).toHaveLength(0) // no ticket, no socket
    expect(statuses.at(-1)).toBe('closed')
    await vi.advanceTimersByTimeAsync(500)
    expect(FakeSocket.all).toHaveLength(1)
    expect(last().url).toBe('ws://core/v1/stream?ticket=t2')
    last().open()
    last().drop()
    await vi.advanceTimersByTimeAsync(500)
    expect(last().url).toBe('ws://core/v1/stream?ticket=t3') // a used ticket is never offered again
    handle.close()
  })
})
