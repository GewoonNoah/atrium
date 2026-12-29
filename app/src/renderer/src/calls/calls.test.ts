import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import type { Call, Message } from '@/api/types'
import { AUDIO, packFrames, readFrames, SIGNAL, VIDEO, type Frame } from './frames'
import { Link } from './link'
import { codecOf } from './picture'
import { fromPcm, toPcm } from './sound'
import { callStatus, clock, recordDetail, recordTitle } from './text'

const bytes = (...values: number[]): Uint8Array<ArrayBuffer> => Uint8Array.from(values)
const signal = (stamp: number, message: unknown): Frame => ({
  kind: SIGNAL,
  stamp,
  data: new TextEncoder().encode(JSON.stringify(message)),
})
const settle = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('frames', () => {
  it('has the shape that the core reads', () => {
    expect([...packFrames([{ kind: VIDEO, key: true, stamp: 258, data: bytes(7, 8) }])]).toEqual([
      2, 1, 0, 0, 0, 2, 0, 0, 1, 2, 7, 8,
    ])
  })

  it('reads back what it wrote, and refuses half a frame', () => {
    const frames = [
      { kind: AUDIO, key: false, stamp: 0, data: bytes(1, 2) },
      { kind: VIDEO, key: true, stamp: 50, data: bytes() },
    ]
    const packed = packFrames(frames)
    expect(readFrames(packed.buffer)).toEqual(frames)
    expect(readFrames(new ArrayBuffer(0))).toEqual([])
    expect(() => readFrames(packed.buffer.slice(0, 11))).toThrow()
  })
})

it('turns sound into samples and back, without overflowing', () => {
  const [low, zero, half, high] = fromPcm(toPcm(Float32Array.of(-3, 0, 0.5, 3)))
  expect([low, zero, half, high].map((v) => Math.round((v ?? 9) * 100))).toEqual([-100, 0, 50, 100])
})

it('reads the codec from the stream itself', () => {
  expect(codecOf(bytes(0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1f, 9))).toBe('avc1.42e01f')
  expect(codecOf(bytes(0, 0, 0, 1, 0x65, 0x42, 0xe0, 0x1f, 9))).toBeNull()
})

it('writes how long a call takes and how it ended', () => {
  expect([0, 65_000, 3_845_000, -5].map(clock)).toEqual(['0:00', '1:05', '1:04:05', '0:00'])
  const call = { state: 'ended', reason: 'busy' } as Call
  expect(callStatus(call)).toBe('On another call')
  expect(callStatus({ ...call, reason: 'hangup' })).toBe('Call ended')
})

describe('the link to the core', () => {
  const on = { frame: vi.fn(), signal: vi.fn(), dropped: vi.fn() }
  beforeEach(() => vi.clearAllMocks())
  /** Never answers, like a call in which nothing happens. */
  const quiet = (_id: string, _c: string, _n: number, s: AbortSignal): Promise<ArrayBuffer> =>
    new Promise((_, no) => s.addEventListener('abort', () => no(new Error('stopped'))))

  it('says which signals it has, and gives a repeated one once', async () => {
    const answers = [
      packFrames([signal(1, 'a'), { kind: AUDIO, stamp: 0, data: bytes(1, 1) }]),
      packFrames([signal(1, 'a'), signal(2, 'b')]),
    ]
    const asked: number[] = []
    const callMedia = vi.fn((id: string, c: string, acked: number, s: AbortSignal) => {
      asked.push(acked)
      const next = answers.shift()
      return next ? Promise.resolve(next.buffer) : quiet(id, c, acked, s)
    })
    const link = new Link({ callMedia, sendCallMedia: vi.fn() }, 'k', 'me', on)
    await settle()
    link.close()
    expect(asked).toEqual([0, 1, 2])
    expect(on.signal.mock.calls).toEqual([['a'], ['b']])
    expect(on.frame).toHaveBeenCalledTimes(1)
  })

  it('stops when the call is over', async () => {
    const callMedia = vi.fn(() => Promise.reject(new ApiError(410, 'call_over', '')))
    new Link({ callMedia, sendCallMedia: vi.fn() }, 'k', 'me', on)
    await settle(450)
    expect(callMedia).toHaveBeenCalledTimes(1)
  })

  it('sends one piece at a time, and a signal again until it arrived', async () => {
    const sent: Frame[][] = []
    let fail = true
    let release = (): void => undefined
    const sendCallMedia = vi.fn(async (_i: string, _c: string, raw: Uint8Array<ArrayBuffer>) => {
      sent.push(readFrames(raw.buffer))
      if (fail) {
        fail = false
        throw new ApiError(503, 'offline', '')
      }
      await new Promise<void>((r) => (release = r))
    })
    const link = new Link({ callMedia: quiet, sendCallMedia }, 'k', 'me', on)
    link.signal('hello')
    await settle(450)
    link.send({ kind: AUDIO, stamp: 0, data: bytes(1, 0) })
    link.send({ kind: AUDIO, stamp: 0, data: bytes(2, 0) })
    expect(sent.map((f) => f.map((x) => [x.kind, x.stamp]))).toEqual([[[3, 1]], [[3, 1]]])
    release()
    await settle()
    expect(sent[2]?.map((f) => f.data[0])).toEqual([1, 2])
    link.close()
  })

  it('leaves out pictures when the line is too slow, and asks for a whole one', async () => {
    const link = new Link(
      { callMedia: quiet, sendCallMedia: () => new Promise(() => undefined) },
      'k',
      'me',
      on,
    )
    // One is on its way and one waits, however large it is. A second would come too late.
    for (let i = 0; i < 3; i += 1)
      link.send({ kind: VIDEO, stamp: 50, data: new Uint8Array(200_000) })
    expect(on.dropped).toHaveBeenCalledTimes(1)
    // What builds on a lost picture stays here, until there is a whole one again.
    const sizes = (): number[] => link['waiting'].map((f) => f.data.length)
    link.send({ kind: VIDEO, stamp: 50, data: new Uint8Array(1) })
    expect(sizes()).toEqual([])
    link.send({ kind: VIDEO, key: true, stamp: 50, data: new Uint8Array(2) })
    link.send({ kind: VIDEO, stamp: 50, data: new Uint8Array(3) })
    expect(sizes()).toEqual([2, 3])
    link.close()
  })
})

describe('the line that a call leaves', () => {
  const line = (is_me: boolean, call: Message['call']): Message =>
    ({ sender: { id: 'x', name: 'Ann', is_me }, call }) as Message

  it('says what it was and how it went', () => {
    const cases: [Message, string, string][] = [
      [line(false, { result: 'missed' }), 'Missed call', ''],
      [line(false, { result: 'missed', video: true }), 'Missed video call', ''],
      [line(true, { result: 'missed' }), 'Voice call', 'No answer'],
      [line(true, { result: 'answered', seconds: 3905, video: true }), 'Video call', '1:05:05'],
      [line(false, { result: 'answered' }), 'Voice call', 'Answered'],
      [line(false, { result: 'declined' }), 'Voice call', 'You declined'],
      [line(false, {}), 'Incoming call', ''],
      [line(false, { group: true }), 'Group call', ''],
    ]
    for (const [m, title, detail] of cases) {
      expect(recordTitle(m)).toBe(title)
      expect(recordDetail(m)).toBe(detail)
    }
  })
})
