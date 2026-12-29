import { ApiError } from '@/api/client'
import type { StreamSocket } from '@/api/stream'
import { isSignedOut } from './account'
import { concat, text, utf8, type Bytes, type Channel } from './crypto'
import { openLine, type Line, type NoLine } from './line'
import { FILE } from './media'
import type { WebSession } from './session'

/**
 * The API of the person's own computer, through the sync server. Many requests share one
 * WebSocket; core/internal/webaccess/session.go has the other side and explains the messages.
 */
const REQUEST = 1
const DATA = 2
const END = 3
const CANCEL = 4
const RESPONSE = 5
const LISTEN = 6
const EVENT = 7
const HELLO = 8
const PART = 9
const MORE = 10
const SINGLE = 11
/** In the hello: this side says how much of an answer it used, so a paused video holds nothing up. */
const FLOW = 1
/**
 * After it in the hello: this side unpacks answers, and says what it used in small steps, so the
 * computer keeps less on its way. What a person asks for then does not wait behind photos.
 */
const LEAN = typeof DecompressionStream === 'undefined' ? 0 : 1
/** Say it in steps of this size; well below what the computer sends without hearing anything. */
const MORE_STEP = 64 * 1024

const PIECE = 48 * 1024
/** Below what the computer takes, so a request that was cancelled cannot get in the way. */
const AT_ONCE = 32
/** Photos and files have places of their own, so a message never waits for them. */
const MEDIA_AT_ONCE = 8
/** Stop reading a file to send while this much still waits to go out. A message goes behind it. */
const HIGH_WATER = 256 << 10
/** A connection that was quiet for this long can have died while the page was away. */
const QUIET = 5000
/** Without an answer within this time a new connection is made next to the old one. */
const ANSWER_WITHIN = 400
/** How often to look at a connection that says nothing while the page is open. */
const LOOK_EVERY = 15_000
/** Nobody waits for that look, so a slow connection gets the time to answer. */
const LOOK_WITHIN = 3000
/**
 * How often to say that the other side cannot be reached. The cloud then gets its key back, and right
 * after a restart it can still refuse that.
 */
const SAY_AGAIN = 5000

function uint32(n: number): Bytes {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, n)
  return out
}

const GONE = 'Your computer cannot be reached right now'
const unreachable = (): ApiError => new ApiError(503, 'offline', GONE)

/** The connection broke before there was an answer. */
class Lost extends ApiError {
  constructor() {
    super(503, 'offline', GONE)
  }
}

/** Lets a number of requests go at once; the others wait for their turn. */
class Places {
  private taken = 0
  private queue: (() => void)[] = []

  constructor(private many: number) {}

  /** Give out a free place immediately, so the request can leave during the input event. */
  take(): (() => void) | Promise<() => void> {
    if (this.taken >= this.many) {
      return new Promise((resolve) => this.queue.push(() => resolve(this.release())))
    }
    this.taken += 1
    return this.release()
  }

  private release(): () => void {
    let given = false
    return () => {
      if (given) return
      given = true
      const next = this.queue.shift()
      if (next) next()
      else this.taken -= 1
    }
  }
}

interface Exchange {
  message: (kind: number, content: Bytes) => void
  /** The connection is gone. */
  lost: () => void
}

/** One connection. It is not used again after it closed. */
class Link {
  private open = new Map<number, Exchange>()
  private last = 0
  heardAt = Date.now()
  closed = false

  private constructor(
    private ws: WebSocket,
    private channel: Channel,
    private onClose: (link: Link) => void,
  ) {
    ws.onmessage = (m: MessageEvent<ArrayBuffer>) => {
      this.heardAt = Date.now()
      try {
        const msg = channel.open(new Uint8Array(m.data))
        const id = new DataView(msg.buffer).getUint32(1)
        this.open.get(id)?.message(msg[0] ?? 0, msg.slice(5))
      } catch (error) {
        console.error('A message from the computer could not be read', error)
        this.close()
      }
    }
    ws.onclose = ws.onerror = () => this.close()
    this.send(HELLO, 0, new Uint8Array([FLOW, LEAN]))
  }

  static async dial(
    session: WebSession,
    host: string,
    onClose: (link: Link) => void,
    begun?: Promise<Line>,
  ): Promise<Link> {
    try {
      let line = await (begun ?? openLine(session, host))
      // The computer does not wait for ever, and the app can take long to load.
      if (line.ws.readyState !== WebSocket.OPEN) line = await openLine(session, host)
      return new Link(line.ws, line.channel, onClose)
    } catch (error) {
      const { status, reason } = error as NoLine
      if (status) throw new ApiError(status, `sync_${reason}`, GONE)
      throw unreachable()
    }
  }

  start(exchange: Exchange): number {
    this.last += 1
    this.open.set(this.last, exchange)
    return this.last
  }

  end(id: number): void {
    this.open.delete(id)
  }

  send(kind: number, id: number, content: Uint8Array = new Uint8Array()): void {
    if (this.closed) return
    const head = new Uint8Array(5)
    head[0] = kind
    new DataView(head.buffer).setUint32(1, id)
    this.ws.send(this.channel.seal(concat(head, content)))
  }

  /** Resolves once most of what was sent has left the browser. */
  async room(): Promise<void> {
    while (!this.closed && this.ws.bufferedAmount > HIGH_WATER)
      await new Promise((r) => setTimeout(r, 30))
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.ws.close()
    const left = [...this.open.values()]
    this.open.clear()
    this.onClose(this)
    for (const x of left) x.lost()
  }
}

/**
 * The body of an answer. Pieces wait here until the page reads them, and only then may the
 * computer send more: used is called with how many bytes were read.
 */
export function bodyStream(used: (bytes: number) => void, cancelled: () => void) {
  const waiting: Bytes[] = []
  let controller!: ReadableStreamDefaultController<Bytes>
  let ended = false
  let wanted = false
  let unsaid = 0
  const move = (): void => {
    const piece = waiting.shift()
    if (piece) {
      wanted = false
      controller.enqueue(piece)
      unsaid += piece.length
      if (unsaid >= MORE_STEP && !ended) {
        used(unsaid)
        unsaid = 0
      }
    } else if (ended) controller.close()
  }
  const stream = new ReadableStream<Bytes>(
    {
      start: (c) => void (controller = c),
      pull: () => {
        wanted = true
        move()
      },
      cancel: () => {
        waiting.length = 0
        cancelled()
      },
    },
    { highWaterMark: 0 },
  )
  return {
    stream,
    push(piece: Bytes) {
      waiting.push(piece)
      if (wanted) move()
    },
    end() {
      ended = true
      if (wanted) move()
    },
    fail(error: unknown) {
      waiting.length = 0
      controller.error(error)
    },
  }
}

const REACTION = /^\/v1\/messages\/[^/]+\/reactions(\/|$)/

/** Asking this again does no harm: it only reads, or the computer knows a message by its number. */
export function repeatable(req: TunnelRequest, path = ''): boolean {
  if (req.method === 'GET') return true
  // A reaction that is there already is not added again, and one that is gone stays gone.
  if (REACTION.test(path)) return true
  if (req.body instanceof FormData) return req.body.has('client_txn_id')
  return typeof req.body === 'string' && req.body.includes('"client_txn_id":')
}

export interface TunnelRequest {
  method: string
  headers?: Record<string, string>
  body?: BodyInit
  signal?: AbortSignal
}

export class Tunnel {
  private link: Promise<Link> | null = null
  private live: Link | null = null
  private checking = false
  private places = new Places(AT_ONCE)
  private mediaPlaces = new Places(MEDIA_AT_ONCE)
  private saidAt = 0
  private gone = new AbortController()
  /** The account ended this session. */
  onSignedOut: () => void = () => undefined
  onUnreachable: () => void = () => undefined

  constructor(
    private session: WebSession,
    readonly host: string,
    /** A connection that was started before there was a tunnel. */
    private begun?: Promise<Line>,
  ) {
    const { signal } = this.gone
    window.addEventListener('offline', () => this.live?.close(), { signal })
    document.addEventListener('visibilitychange', () => void this.check(), { signal })
    const look = setInterval(() => void this.check(LOOK_WITHIN), LOOK_EVERY)
    signal.addEventListener('abort', () => clearInterval(look))
  }

  /** For a computer that is not needed any more. */
  close(): void {
    this.gone.abort()
    this.live?.close()
  }

  /** Connects, or gives the connection there is. */
  connect(): Promise<Link> {
    if (this.link) return this.link
    const link = this.dial().then(
      (made) => (this.live = made),
      (error: unknown) => {
        if (this.link === link) this.link = null
        if (isSignedOut(error)) this.onSignedOut()
        else if (Date.now() - this.saidAt > SAY_AGAIN) {
          this.saidAt = Date.now()
          this.onUnreachable()
        }
        throw error
      },
    )
    this.link = link
    return link
  }

  private dial(): Promise<Link> {
    const { begun } = this
    this.begun = undefined
    const onClose = (closed: Link): void => {
      if (this.live === closed) this.link = this.live = null
    }
    return Link.dial(this.session, this.host, onClose, begun)
  }

  /**
   * After a sleep, or on another network, the connection can be dead without the browser knowing. Whichever comes first
   * wins: an answer over the old one, or a new one.
   */
  private async check(within = ANSWER_WITHIN): Promise<void> {
    const old = this.live
    if (document.visibilityState !== 'visible' || !old || this.checking) return
    if (Date.now() - old.heardAt < QUIET) return
    this.checking = true
    try {
      const answer = this.exchange(old, '/v1/health', { method: 'GET' }).then(
        () => true,
        () => false,
      )
      const late = new Promise<null>((r) => setTimeout(() => r(null), within))
      if ((await Promise.race([answer, late])) !== null) return
      const fresh = this.dial()
      const lives = await Promise.race([answer, fresh.then(() => false)])
      if (lives || this.live !== old)
        return void fresh.then((l) => l.close()).catch(() => undefined)
      const link = await fresh
      this.live = link
      this.link = Promise.resolve(link)
      old.close() // what still waited on it is asked again over the new one
    } catch {
      old.close()
    } finally {
      this.checking = false
    }
  }

  /** Like fetch, for a path of the local API. */
  async fetch(path: string, req: TunnelRequest): Promise<Response> {
    const places = FILE.test(path) ? this.mediaPlaces : this.places
    for (let again = repeatable(req, path); ; again = false) {
      req.signal?.throwIfAborted()
      const place = places.take()
      const release = typeof place === 'function' ? place : await place
      try {
        const link = this.live ?? (await this.connect())
        req.signal?.throwIfAborted()
        return await this.exchange(link, path, req, release)
      } catch (error) {
        release()
        if (!again || !(error instanceof Lost)) throw error
      }
    }
  }

  /** One request over this connection. `release` is called when all of the answer is there. */
  private exchange(
    link: Link,
    path: string,
    req: TunnelRequest,
    release: () => void = () => undefined,
  ): Promise<Response> {
    if (link.closed) return Promise.reject(new Lost())
    // The browser knows how to turn a form or a file into bytes, and what type that is.
    const body = req.body === undefined ? null : new Response(req.body)
    const type = req.headers?.['Content-Type'] ?? body?.headers.get('Content-Type')
    return new Promise((resolve, reject) => {
      let answer: ReturnType<typeof bodyStream> | null = null
      let over = false
      const finish = (): void => {
        over = true
        link.end(id)
        release()
        req.signal?.removeEventListener('abort', abort)
      }
      const fail = (error: unknown): void => {
        finish()
        answer?.fail(error)
        reject(error as Error)
      }
      const cancel = (): void => link.send(CANCEL, id)
      const abort = (): void => {
        cancel()
        fail(req.signal?.reason)
      }
      const id = link.start({
        lost: () => fail(new Lost()),
        message: (kind, content) => {
          if (kind === RESPONSE || kind === SINGLE) {
            // A short answer fits in one message. Only its header is JSON.
            const end = kind === SINGLE ? content.indexOf(10) : content.length
            if (end < 0) return fail(unreachable())
            const { status, headers, flow, deflate } = JSON.parse(
              text(content.subarray(0, end)),
            ) as {
              status: number
              headers: Record<string, string>
              flow?: boolean
              deflate?: boolean
            }
            const empty = [204, 205, 304].includes(status)
            if (kind === SINGLE) {
              const data = content.subarray(end + 1)
              const body = empty
                ? null
                : deflate
                  ? new Response(data).body!.pipeThrough(new DecompressionStream('deflate-raw'))
                  : data
              const response = new Response(body, { status, headers })
              finish()
              return resolve(response)
            }
            answer = bodyStream(
              (bytes) => flow && !over && link.send(MORE, id, uint32(bytes)),
              () => {
                if (over) return
                cancel()
                finish()
              },
            )
            const stream = deflate
              ? answer.stream.pipeThrough(new DecompressionStream('deflate-raw'))
              : answer.stream
            resolve(new Response(empty ? null : stream, { status, headers }))
          } else if (kind === DATA) {
            answer?.push(content)
          } else if (kind === END) {
            finish()
            answer?.end()
          } else if (kind === CANCEL) {
            fail(unreachable())
          }
        },
      })
      req.signal?.addEventListener('abort', abort)
      const head = {
        method: req.method,
        path,
        single: true,
        content_type: type || undefined,
        range: req.headers?.Range,
        body: !!body,
      }
      link.send(REQUEST, id, utf8(JSON.stringify(head)))
      if (body) {
        this.sendBody(link, id, body, () => req.signal?.aborted ?? false).catch((e: unknown) => {
          cancel()
          fail(e)
        })
      }
    })
  }

  private async sendBody(link: Link, id: number, body: Response, stop: () => boolean) {
    const reader = body.body?.getReader()
    for (;;) {
      const next = await reader?.read()
      if (stop()) return void reader?.cancel()
      if (!next || next.done) break
      for (let at = 0; at < next.value.length; at += PIECE) {
        link.send(DATA, id, next.value.subarray(at, at + PIECE))
        await link.room()
      }
    }
    link.send(END, id)
  }

  /** Every change on the computer, in the shape of the WebSocket the desktop app uses. */
  async listen(since: number | undefined): Promise<StreamSocket> {
    const link = await this.connect()
    let parts: Bytes[] = []
    const socket: StreamSocket = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      close: () => {
        link.end(id)
        link.send(CANCEL, id)
        closed()
      },
    }
    let done = false
    const closed = (): void => {
      if (done) return
      done = true
      socket.onclose?.()
    }
    const id = link.start({
      lost: closed,
      message: (kind, content) => {
        if (kind === PART) parts.push(content)
        else if (kind === EVENT) {
          const data = text(parts.length ? concat(...parts, content) : content)
          parts = []
          socket.onmessage?.({ data })
        } else {
          link.end(id)
          closed()
        }
      },
    })
    // After the caller had the time to set its handlers.
    queueMicrotask(() =>
      setTimeout(() => {
        if (done) return
        if (link.closed) return closed()
        link.send(LISTEN, id, utf8(JSON.stringify({ since: since ?? 0 })))
        socket.onopen?.()
      }),
    )
    return socket
  }
}
