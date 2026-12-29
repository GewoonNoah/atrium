import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, type AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import type { ChatPicture, PictureId } from '@/lib/chatPictures'
import { startPictureBridge } from './pictureBridge'

const stored = vi.hoisted(() => {
  const local = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  })
  return { local, pictures: new Map<string, { id: string; blob: Blob }>() }
})
vi.mock('@/lib/localDb', () => ({
  localDb:
    () =>
    async (_mode: string, act: (s: unknown) => unknown): Promise<unknown> =>
      act({
        getAll: () => [...stored.pictures.values()],
        put: (v: { id: string; blob: Blob }, id: string) => (stored.pictures.set(id, v), id),
        delete: (id: string) => void stored.pictures.delete(id),
        clear: () => void stored.pictures.clear(),
      }),
}))
const { chatPictures, keepChatPicture, loadChatPictures, removeChatPicture } =
  await import('@/lib/chatPictures')

const A = 'photo-aaaaaa1' as PictureId
const B = 'photo-bbbbbb1' as PictureId
const picture = (id: PictureId): ChatPicture => ({
  id,
  blob: new Blob(['RIFF'], { type: 'image/webp' }),
  url: `blob:${id}`,
})
const here = (): string[] => chatPictures().map((p) => p.id)
const wait = (ms = 1000): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

let there: Map<string, string>
let bridge: ReturnType<typeof startPictureBridge>
const list = vi.fn(async () => [...there.keys()])

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  stored.local.clear()
  stored.pictures.clear()
  await loadChatPictures()
  there = new Map()
  list.mockImplementation(async () => [...there.keys()])
  setClient({
    syncBackgrounds: list,
    syncBackground: async (id: string) => ({ data: there.get(id) }),
    syncPutBackground: async (id: string, data: string) => void there.set(id, data),
    syncRemoveBackground: async (id: string) => void there.delete(id),
  } as unknown as AtriumClient)
  bridge = startPictureBridge()
})
afterEach(() => {
  bridge.stop()
  vi.useRealTimers()
})

it('sends what is here and fetches what is there', async () => {
  await keepChatPicture(picture(A))
  there.set(B, btoa('RIFF'))
  bridge.look()
  await wait()
  expect(here()).toEqual([A, B])
  expect(there.get(A)).toBe(btoa('RIFF'))
})

it('sends a new picture by itself, and does not go on asking', async () => {
  bridge.look()
  await wait()
  await keepChatPicture(picture(A))
  await wait()
  expect([...there.keys()]).toEqual([A])
  const asked = list.mock.calls.length
  await wait(120_000)
  expect(list.mock.calls.length).toBe(asked)
})

it('removes on both sides, and an undo puts it back', async () => {
  await keepChatPicture(picture(A))
  await keepChatPicture(picture(B))
  bridge.look()
  await wait()
  await removeChatPicture(A)
  await wait()
  expect([...there.keys()]).toEqual([B])
  await keepChatPicture(picture(A))
  await wait()
  expect([...there.keys()].sort()).toEqual([A, B])
  there.delete(B) // on another device
  bridge.look()
  await wait()
  expect(here()).toEqual([A])
})

it('does not take an emptied browser for a removal', async () => {
  await keepChatPicture(picture(A))
  bridge.look()
  await wait()
  stored.pictures.clear()
  bridge.look()
  await wait()
  expect(here()).toEqual([A])
  expect([...there.keys()]).toEqual([A])
})

it('removes later what was removed while the core did not answer', async () => {
  await keepChatPicture(picture(A))
  bridge.look()
  await wait()
  list.mockRejectedValue(new Error('offline'))
  await removeChatPicture(A)
  await wait()
  expect([...there.keys()]).toEqual([A])
  list.mockImplementation(async () => [...there.keys()])
  await wait(31_000)
  expect([...there.keys()]).toEqual([])
  expect(here()).toEqual([])
})

it('leaves an older Atrium alone', async () => {
  list.mockRejectedValue(new ApiError(404, 'not_found', 'no'))
  await keepChatPicture(picture(A))
  bridge.look()
  await wait(120_000)
  expect(list).toHaveBeenCalledTimes(1)
  expect(here()).toEqual([A])
})
