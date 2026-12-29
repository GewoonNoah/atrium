import type { ShareSource } from '@shared/ipc'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pickScreen, type Choice } from './share'

const source = (id: string, picture = ''): ShareSource => ({
  id,
  kind: 'window',
  name: id,
  picture,
})
const chooseShare = vi.fn(async () => undefined)
const shareSources = vi.fn(async (pictures: boolean) =>
  pictures
    ? [source('new', 'n'), source('b', 'pb'), source('a', 'pa')]
    : [source('a'), source('b')],
)
const getDisplayMedia = vi.fn()

/** A screen that gives a picture, or one that stays silent. */
const screen = (picture: boolean): { stream: MediaStream; stop: ReturnType<typeof vi.fn> } => {
  const stop = vi.fn()
  const track = { stop, picture }
  return { stream: { getTracks: () => [track], getVideoTracks: () => [track] } as never, stop }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { atrium: { chooseShare, shareSources } })
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
  vi.stubGlobal(
    'MediaStreamTrackProcessor',
    class {
      readable: unknown
      constructor({ track }: { track: { picture: boolean } }) {
        const got = [{ done: !track.picture, value: { close: vi.fn() } }, { done: true }]
        const read = async (): Promise<unknown> => got.shift()
        this.readable = { getReader: () => ({ read, cancel: async () => undefined }) }
      }
    },
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** Picks the first window as soon as there is a list. */
const first = (choice: Choice | null): void => choice?.pick('a')

it('shows the names at once, and the pictures later without moving anything', async () => {
  const shown: (string[] | null)[] = []
  let pick: Choice['pick'] = () => undefined
  const done = pickScreen((choice) => {
    shown.push(choice && choice.sources.map((s) => `${s.id}:${s.picture}`))
    if (choice) pick = choice.pick
  })
  await vi.runAllTimersAsync()
  pick(null)
  expect(await done).toBeNull()
  expect(shown).toEqual([['a:', 'b:'], ['a:pa', 'b:pb', 'new:n'], null])
})

it('opens a screen again when the first one gives no picture', async () => {
  const silent = screen(false)
  const good = screen(true)
  getDisplayMedia.mockResolvedValueOnce(silent.stream).mockResolvedValueOnce(good.stream)
  const opened = pickScreen(first)
  await vi.runAllTimersAsync()
  expect(await opened).toBe(good.stream)
  expect(silent.stop).toHaveBeenCalled()
  expect(good.stop).not.toHaveBeenCalled()
  expect(chooseShare).toHaveBeenCalledTimes(2)
})

it('says so when there is no picture at all, and leaves nothing open', async () => {
  const silent = [screen(false), screen(false)]
  for (const s of silent) getDisplayMedia.mockResolvedValueOnce(s.stream)
  const opened = expect(pickScreen(first)).rejects.toThrow('no picture')
  await vi.runAllTimersAsync()
  await opened
  for (const s of silent) expect(s.stop).toHaveBeenCalled()
})

it('never asks twice when the browser asks', async () => {
  vi.stubGlobal('window', {})
  const silent = screen(false)
  getDisplayMedia.mockResolvedValue(silent.stream)
  expect(await pickScreen(first)).toBe(silent.stream)
  expect(getDisplayMedia).toHaveBeenCalledTimes(1)
})
