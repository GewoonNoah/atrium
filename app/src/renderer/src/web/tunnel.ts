import { ApiError } from '@/api/client'
import type { StreamSocket } from '@/api/stream'
import { call, isSignedOut } from './account'
import { concat, offerChannel, text, utf8, type Bytes, type Channel } from './crypto'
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
/** In the hello: this side says how much of an answer it used, so a paused video holds nothing up. */
const FLOW = 1
/** Say it in steps of this size; well below what the computer sends without hearing anything. */
const MORE_STEP = 256 * 1024

const PIECE = 48 * 1024
/** Below what the computer takes, so a request that was cancelled cannot get in the way. */
const AT_ONCE = 32
/** Stop reading a file to send while this much still waits to go out. */
const HIGH_WATER = 1 << 20
const OPEN_WITHIN = 20_000
/** How often to say that the other side cannot be reached. */
const SAY_AGAIN = 60_000

function uint32(n: number): Bytes {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, n)
  return out
}

const unreachable = (): ApiError =>
  new ApiError(503, 'offline', 'Your computer cannot be reached right now')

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
    private onClose: () => void,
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
    this.send(HELLO, 0, new Uint8Array([FLOW]))
  }

  static async dial(session: WebSession, host: string, onClose: () => void): Promise<Link> {
    const { ticket } = await call<{ ticket: string }>('POST', '/v1/relay/ticket', {
      token: session.token,
      body: { host },
    })
    const offer = offerChannel(session.dataKey, host)
    const ws = new WebSocket(
      `${location.origin.replace(/^http/, 'ws')}/v1/relay/client?ticket=${encodeURIComponent(ticket)}`,
    )
    ws.binaryType = 'arraybuffer'
    return new Promise((resolve, reject) => {
      const fail = (): void => {
        clearTimeout(timer)
        ws.onclose = ws.onerror = ws.onmessage = null
        ws.close()
        reject(unreachable())
      }
      const timer = setTimeout(fail, OPEN_WITHIN)
      ws.onclose = ws.onerror = fail
      ws.onopen = () => ws.send(offer.hello)
      ws.onmessage = (m: MessageEvent<ArrayBuffer>) => {
        try {
          const link = new Link(ws, offer.accept(new Uint8Array(m.data)), onClose)
          clearTimeout(timer)
          resolve(link)
        } catch {
          fail()
        }
      }
    })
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
    this.onClose()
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

export interface TunnelRequest {
  method: string
  headers?: Record<string, string>
  body?: BodyInit
  signal?: AbortSignal
}

export class Tunnel {
  private link: Promise<Link> | null = null
  private live: Link | null = null
  private running = 0
  private queue: (() => void)[] = []
  private saidAt = 0
  private gone = new AbortController()

  constructor(
    private session: WebSession,
    readonly host: string,
    private onSignedOut: () => void,
    private onUnreachable: () => void = () => undefined,
  ) {
    const { signal } = this.gone
    window.addEventListener('offline', () => this.live?.close(), { signal })
    document.addEventListener('visibilitychange', () => void this.check(), { signal })
  }

  /** For a computer that is not needed any more. */
  close(): void {
    this.gone.abort()
    this.live?.close()
  }

  /** Connects, or gives the connection there is. */
  connect(): Promise<Link> {
    this.link ??= Link.dial(this.session, this.host, () => {
      this.link = this.live = null
    }).then(
      (link) => (this.live = link),
      (error: unknown) => {
        this.link = null
        if (isSignedOut(error)) this.onSignedOut()
        else if (Date.now() - this.saidAt > SAY_AGAIN) {
          this.saidAt = Date.now()
          this.onUnreachable()
        }
        throw error
      },
    )
    return this.link
  }

  /** After a sleep the connection can be dead without the browser knowing. */
  private async check(): Promise<void> {
    const link = this.live
    if (document.visibilityState !== 'visible' || !link || Date.now() - link.heardAt < 30_000)
      return
    try {
      await this.fetch('/v1/health', { method: 'GET', signal: AbortSignal.timeout(8000) })
    } catch {
      link.close()
    }
  }

  private async slot(): Promise<() => void> {
    if (this.running >= AT_ONCE) await new Promise<void>((r) => this.queue.push(r))
    else this.running += 1
    let given = false
    return () => {
      if (given) return
      given = true
      const next = this.queue.shift()
      if (next) next()
      else this.running -= 1
    }
  }

  /** Like fetch, for a path of the local API. */
  async fetch(path: string, req: TunnelRequest): Promise<Response> {
    req.signal?.throwIfAborted()
    const link = await this.connect()
    const release = await this.slot()
    if (link.closed || req.signal?.aborted) {
      release()
      req.signal?.throwIfAborted()
      throw unreachable()
    }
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
        lost: () => fail(unreachable()),
        message: (kind, content) => {
          if (kind === RESPONSE) {
            const { status, headers, flow } = JSON.parse(text(content)) as {
              status: number
              headers: Record<string, string>
              flow?: boolean
            }
            const empty = [204, 205, 304].includes(status)
            answer = bodyStream(
              (bytes) => flow && !over && link.send(MORE, id, uint32(bytes)),
              () => {
                if (over) return
                cancel()
                finish()
              },
            )
            resolve(new Response(empty ? null : answer.stream, { status, headers }))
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
