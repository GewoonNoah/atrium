import { deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { text, utf8, type Bytes } from './crypto'
import type * as crypto from './crypto'
import type { WebSession } from './session'

let page: EventTarget
vi.stubGlobal('window', new EventTarget())
vi.stubGlobal('location', { origin: 'https://atrium.test' })

vi.mock('./crypto', async (original) => ({
  ...(await original<typeof crypto>()),
  offerChannel: () => ({
    hello: new Uint8Array(1),
    accept: () => ({ seal: (b: Bytes) => b, open: (b: Bytes) => b }),
  }),
}))
const { Tunnel, repeatable } = await import('./tunnel')
const { openLine } = await import('./line')

interface Asked {
  id: number
  path: string
}

/** The computer at the other end. The seal is left out here. */
class Socket {
  static OPEN = 1
  readyState = 1
  static all: Socket[] = []
  bufferedAmount = 0
  asked: Asked[] = []
  hello: number[] = []
  join = ''
  closed = false
  onopen: (() => void) | null = null
  onclose: ((e: { code: number; reason: string }) => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((m: { data: ArrayBuffer }) => void) | null = null

  constructor() {
    Socket.all.push(this)
    setTimeout(() => this.onopen?.())
  }

  send(raw: Bytes | string): void {
    if (typeof raw === 'string') return void (this.join = raw)
    if (raw.length === 1) return void setTimeout(() => this.onmessage?.({ data: raw.buffer }))
    const id = new DataView(raw.buffer).getUint32(1)
    if (raw[0] === 8) this.hello = [...raw.slice(5)]
    if (raw[0] === 1) this.asked.push({ id, path: (JSON.parse(text(raw.slice(5))) as Asked).path })
  }

  close(): void {
    this.closed = true
    this.readyState = 3
  }

  private say(kind: number, id: number, content: Uint8Array = new Uint8Array()): void {
    const raw = new Uint8Array(5 + content.length)
    raw[0] = kind
    new DataView(raw.buffer).setUint32(1, id)
    raw.set(content, 5)
    this.onmessage?.({ data: raw.buffer })
  }

  answer(path: string, body = '{}', deflate = false): void {
    const { id } = this.asked.find((a) => a.path === path) as Asked
    this.say(5, id, utf8(JSON.stringify({ status: 200, headers: {}, flow: true, deflate })))
    this.say(2, id, deflate ? deflateRawSync(body) : utf8(body))
    this.say(3, id)
  }
}
vi.stubGlobal('WebSocket', Socket)

const session = { token: 't', dataKey: new Uint8Array(32) } as WebSession
const at = (n: number): Socket => Socket.all[n] as Socket
const paths = (n: number): string[] => at(n).asked.map((a) => a.path)
const get = { method: 'GET' }

beforeEach(() => {
  vi.useFakeTimers()
  Socket.all = []
  // A page of its own, so the connections of an earlier test hear nothing.
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', page)
})
afterEach(() => vi.useRealTimers())

async function connected() {
  const tunnel = new Tunnel(session, 'desk')
  const made = tunnel.connect()
  await vi.advanceTimersByTimeAsync(5)
  await made
  return tunnel
}

describe('the connection to the computer', () => {
  it('says that it unpacks answers, and does', async () => {
    const tunnel = await connected()
    expect(at(0).hello).toEqual([1, 1])
    const answer = tunnel.fetch('/v1/chats', get)
    await vi.advanceTimersByTimeAsync(1)
    const body = JSON.stringify({ chats: 'x'.repeat(5000) })
    at(0).answer('/v1/chats', body, true)
    vi.useRealTimers()
    expect(await (await answer).text()).toBe(body)
  })

  it('says who it is, and hears why it may not connect', async () => {
    const tunnel = new Tunnel(session, 'desk')
    tunnel.onSignedOut = vi.fn()
    const made = tunnel.connect().catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(0)
    expect(JSON.parse(at(0).join)).toEqual({ token: 't', host: 'desk' })
    at(0).onclose?.({ code: 4401, reason: 'session_revoked' })
    expect(await made).toMatchObject({ status: 401, code: 'sync_session_revoked' })
    expect(tunnel.onSignedOut).toHaveBeenCalledOnce()
  })

  it('takes over a connection that was started before, unless it is gone', async () => {
    const begin = async () => {
      const line = openLine(session, 'desk')
      await vi.advanceTimersByTimeAsync(5)
      return line
    }
    const line = await begin()
    await new Tunnel(session, 'desk', Promise.resolve(line)).connect()
    expect(Socket.all).toHaveLength(1)
    expect(at(0).hello).toEqual([1, 1])

    const old = await begin()
    old.ws.close()
    const made = new Tunnel(session, 'desk', Promise.resolve(old)).connect()
    await vi.advanceTimersByTimeAsync(5)
    await made
    expect(at(2).hello).toEqual([1, 1])
  })

  it('lets a message go while many photos are still loading', async () => {
    const tunnel = await connected()
    for (let i = 0; i < 60; i += 1) void tunnel.fetch(`/v1/media/${i}`, get).catch(() => undefined)
    void tunnel.fetch('/v1/chats/c1/messages', { method: 'POST' }).catch(() => undefined)
    await vi.advanceTimersByTimeAsync(1)
    expect(paths(0)).toContain('/v1/chats/c1/messages')
    expect(paths(0).filter((p) => p.startsWith('/v1/media/'))).toHaveLength(8)
    at(0).answer('/v1/media/0')
    await vi.advanceTimersByTimeAsync(1)
    expect(paths(0)).toContain('/v1/media/8')
  })

  it('asks once more over a new connection when that does no harm', async () => {
    const tunnel = await connected()
    const body = JSON.stringify({ text: 'Hi', client_txn_id: 'a' })
    const sent = tunnel.fetch('/v1/chats/c1/messages', { method: 'POST', body })
    const other = tunnel.fetch('/v1/chats/c1/leave', { method: 'POST' }).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(1)
    at(0).onclose?.({ code: 1006, reason: '' })
    await vi.advanceTimersByTimeAsync(5)
    expect(await other).toBeInstanceOf(Error)
    expect(paths(1)).toEqual(['/v1/chats/c1/messages'])
    at(1).answer('/v1/chats/c1/messages')
    expect((await sent).status).toBe(200)
  })

  it('replaces a connection that died while the page was away', async () => {
    const tunnel = await connected()
    await vi.advanceTimersByTimeAsync(20_000)
    page.dispatchEvent(new Event('visibilitychange'))
    const list = tunnel.fetch('/v1/labels', get)
    await vi.advanceTimersByTimeAsync(1100)
    expect(at(0).closed).toBe(true)
    expect(paths(1)).toEqual(['/v1/labels'])
    at(1).answer('/v1/labels')
    expect((await list).status).toBe(200)
  })

  it('keeps a connection that is only slow', async () => {
    await connected()
    await vi.advanceTimersByTimeAsync(20_000)
    page.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(1000)
    at(0).answer('/v1/health')
    await vi.advanceTimersByTimeAsync(50)
    expect(at(0).closed).toBe(false)
    expect(at(1).closed).toBe(true)
  })
})

describe('repeatable', () => {
  it('is what only reads, and a message with its number', () => {
    const form = new FormData()
    expect(repeatable({ method: 'POST', body: form })).toBe(false)
    form.set('client_txn_id', 'a')
    expect(repeatable({ method: 'POST', body: form })).toBe(true)
    expect(repeatable({ method: 'GET' })).toBe(true)
    expect(repeatable({ method: 'DELETE' })).toBe(false)
    expect(repeatable({ method: 'POST', body: '{"text":"client_txn_id"}' })).toBe(false)
  })
})
