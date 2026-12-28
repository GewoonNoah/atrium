import { connect } from 'node:net'
import { posix } from 'node:path'

/**
 * Asks a Wayland desktop to tell when nobody touched the computer for some time. Chromium says
 * nothing about that on desktops such as Hyprland: there it is always 0 seconds. The desktop itself
 * does know, over ext-idle-notify-v1, and that takes a handful of messages on its socket.
 */

const DISPLAY = 1
const REGISTRY = 2
const SYNC = 3
const SEAT = 4
const NOTIFIER = 5
const NOTIFICATION = 6

/** Far above any message this asks for. */
const MAX_BUFFER = 1024 * 1024

export function waylandSocket(env: Record<string, string | undefined>): string | null {
  const { WAYLAND_DISPLAY: name, XDG_RUNTIME_DIR: folder } = env
  if (!name) return null
  if (posix.isAbsolute(name)) return name
  return folder ? posix.join(folder, name) : null
}

const uints = (...values: number[]): Buffer => {
  const out = Buffer.alloc(values.length * 4)
  values.forEach((value, i) => out.writeUInt32LE(value, i * 4))
  return out
}

/** Text goes with its length and a zero, filled up to four bytes. */
const text = (value: string): Buffer => {
  const bytes = Buffer.from(`${value}\0`)
  return Buffer.concat([uints(bytes.length), bytes, Buffer.alloc(-bytes.length & 3)])
}

const message = (object: number, code: number, body: Buffer): Buffer =>
  Buffer.concat([uints(object, ((8 + body.length) << 16) | code), body])

/**
 * Tells true when nobody touched the computer for `after` ms and false when somebody is back. Null
 * when this desktop cannot tell, or stopped telling. Returns how to stop.
 */
export function watchWaylandIdle(
  path: string,
  after: number,
  tell: (idle: boolean | null) => void,
): () => void {
  const socket = connect(path)
  // Numbers in the protocol are in the order of the processor: little-endian on all of ours.
  let rest: Buffer = Buffer.alloc(0)
  const found = new Map<string, number>()
  let done = false
  const stop = (): void => {
    if (done) return
    done = true
    socket.destroy()
    tell(null)
  }

  const bind = (name: string, id: number): Buffer =>
    message(REGISTRY, 0, Buffer.concat([uints(found.get(name)!), text(name), uints(1, id)]))

  function on(object: number, code: number, body: Buffer): void {
    if (object === DISPLAY && code === 0)
      stop() // an error, after which nothing comes
    else if (object === REGISTRY && code === 0) {
      const length = body.readUInt32LE(4)
      found.set(body.toString('utf8', 8, 8 + length - 1), body.readUInt32LE(0))
    } else if (object === SYNC) {
      if (!found.has('wl_seat') || !found.has('ext_idle_notifier_v1')) return stop()
      socket.write(
        Buffer.concat([
          bind('wl_seat', SEAT),
          bind('ext_idle_notifier_v1', NOTIFIER),
          message(NOTIFIER, 1, uints(NOTIFICATION, after, SEAT)),
        ]),
      )
      tell(false)
    } else if (object === NOTIFICATION) tell(code === 0)
  }

  socket.on('connect', () =>
    socket.write(
      Buffer.concat([message(DISPLAY, 1, uints(REGISTRY)), message(DISPLAY, 0, uints(SYNC))]),
    ),
  )
  socket.on('data', (data: Buffer) => {
    rest = Buffer.concat([rest, data])
    try {
      while (!done && rest.length >= 8) {
        const head = rest.readUInt32LE(4)
        const size = head >>> 16
        if (size < 8 || rest.length > MAX_BUFFER) return stop()
        if (rest.length < size) return
        const body = rest.subarray(8, size)
        const object = rest.readUInt32LE(0)
        rest = rest.subarray(size)
        on(object, head & 0xffff, body)
      }
    } catch {
      stop()
    }
  })
  socket.on('error', stop)
  socket.on('close', stop)
  return stop
}
