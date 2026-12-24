import { offerChannel, type Channel } from './crypto'
import type { WebSession } from './session'

// The first steps of a connection to the computer (tunnel.ts). start.ts takes them while the
// browser still loads the app, so nothing of the app, and no text for a person, belongs in here.

const OPEN_WITHIN = 20_000
/** The server closes a connection it does not want with this plus an HTTP status. */
const REFUSED = 4000

/** Why there is no line. Without a status nobody answered. */
export interface NoLine {
  status?: number
  reason?: string
}

export interface Line {
  ws: WebSocket
  channel: Channel
}

/** What start.ts leaves for the app. */
export interface Early {
  host: string
  line: Promise<Line>
}

declare global {
  interface Window {
    atriumEarly?: Early
  }
}

/** Connects and agrees on keys. The computer says nothing more until the first message to it. */
export function openLine(session: WebSession, host: string): Promise<Line> {
  const offer = offerChannel(session.dataKey, host)
  const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/v1/relay/client`)
  ws.binaryType = 'arraybuffer'
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      clearTimeout(timer)
      ws.onclose = ws.onerror = ws.onmessage = null
    }
    const fail = (why: NoLine = {}): void => {
      finish()
      ws.close()
      reject(Object.assign(new Error('No line'), why))
    }
    const timer = setTimeout(fail, OPEN_WITHIN)
    ws.onerror = () => fail()
    ws.onclose = ({ code, reason }) =>
      fail(code > REFUSED ? { status: code - REFUSED, reason } : undefined)
    ws.onopen = () => {
      // Both at once: the server passes the second on as soon as it knows who this is.
      ws.send(JSON.stringify({ token: session.token, host }))
      ws.send(offer.hello)
    }
    ws.onmessage = (m: MessageEvent<ArrayBuffer>) => {
      try {
        const channel = offer.accept(new Uint8Array(m.data))
        finish()
        resolve({ ws, channel })
      } catch {
        fail()
      }
    }
  })
}
