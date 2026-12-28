import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchWaylandIdle, waylandSocket } from './waylandIdle'

const event = (object: number, code: number, ...body: (number | string)[]): Buffer => {
  const parts = body.map((part) => {
    if (typeof part === 'number') {
      const out = Buffer.alloc(4)
      out.writeUInt32LE(part)
      return out
    }
    const bytes = Buffer.from(`${part}\0`)
    const out = Buffer.alloc(4 + Math.ceil(bytes.length / 4) * 4)
    out.writeUInt32LE(bytes.length)
    bytes.copy(out, 4)
    return out
  })
  const rest = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32LE(object)
  head.writeUInt32LE(((8 + rest.length) << 16) | code, 4)
  return Buffer.concat([head, rest])
}

describe('waylandSocket', () => {
  it('finds the socket of the desktop', () => {
    const XDG_RUNTIME_DIR = '/run/user/1000'
    expect(waylandSocket({ XDG_RUNTIME_DIR, WAYLAND_DISPLAY: 'wayland-1' })).toBe(
      '/run/user/1000/wayland-1',
    )
    expect(waylandSocket({ WAYLAND_DISPLAY: '/tmp/way' })).toBe('/tmp/way')
    expect(waylandSocket({ WAYLAND_DISPLAY: 'wayland-1' })).toBeNull()
    expect(waylandSocket({ XDG_RUNTIME_DIR })).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('watchWaylandIdle', () => {
  let close = (): void => undefined
  afterEach(() => close())

  /** A desktop with these parts. Answers the first two requests and keeps what comes after. */
  async function desktop(...parts: string[]) {
    const folder = mkdtempSync(join(tmpdir(), 'atrium-way-'))
    const path = join(folder, 'way')
    let asked: Buffer = Buffer.alloc(0)
    let client: Socket | null = null
    const server = createServer((socket) => {
      client = socket
      socket.on('error', () => undefined)
      socket.once('data', () => {
        socket.on('data', (data: Buffer) => (asked = Buffer.concat([asked, data])))
        const all = Buffer.concat([
          ...parts.map((name, i) => event(2, 0, 10 + i, name, 1)),
          event(3, 0, 0),
        ])
        // In two pieces, as a socket may.
        socket.write(all.subarray(0, 13))
        setTimeout(() => socket.write(all.subarray(13)), 10)
      })
    })
    await new Promise<void>((ready) => server.listen(path, ready))
    const tell = vi.fn()
    const stop = watchWaylandIdle(path, 5000, tell)
    close = () => {
      stop()
      client?.destroy()
      server.close()
      rmSync(folder, { recursive: true, force: true })
    }
    return { tell, asked: () => asked, send: (data: Buffer) => client!.write(data) }
  }

  it('says when somebody leaves and comes back', async () => {
    const { tell, asked, send } = await desktop('wl_output', 'wl_seat', 'ext_idle_notifier_v1')
    await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith(false))
    await vi.waitFor(() =>
      expect(asked()).toEqual(
        Buffer.concat([
          event(2, 0, 11, 'wl_seat', 1, 4),
          event(2, 0, 12, 'ext_idle_notifier_v1', 1, 5),
          event(5, 1, 6, 5000, 4),
        ]),
      ),
    )
    send(event(6, 0))
    await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith(true))
    send(event(6, 1))
    await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith(false))
    send(event(1, 0, 6, 0, 'no'))
    await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith(null))
  })

  it('says it cannot tell on a desktop without this', async () => {
    const { tell } = await desktop('wl_seat')
    await vi.waitFor(() => expect(tell.mock.calls).toEqual([[null]]))
  })

  it('says it cannot tell without a desktop', async () => {
    const tell = vi.fn()
    watchWaylandIdle(join(tmpdir(), 'atrium-no-such-socket'), 5000, tell)
    await vi.waitFor(() => expect(tell.mock.calls).toEqual([[null]]))
  })
})
