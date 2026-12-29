import { beforeEach, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ web: true, iphone: false }))
vi.mock('@/lib/web', () => ({
  get isWebVersion() {
    return at.web
  },
}))
vi.mock('@/web/installed', () => ({ isAppleTouch: () => at.iphone, isInstalled: () => at.iphone }))
const { watchQuestion } = await import('./askedAgain')

let state: Record<string, string>
beforeEach(() => {
  const kept = new Map<string, string>()
  Object.assign(at, { web: true, iphone: false })
  state = { microphone: 'prompt', camera: 'prompt' }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  })
  vi.stubGlobal('navigator', {
    permissions: { query: ({ name }: { name: string }) => Promise.resolve({ state: state[name] }) },
  })
})
const call = (video = false) => watchQuestion(video)()

it('says once that the browser asks again', async () => {
  expect(await call()).toBe(false)
  expect(await call()).toBe(true)
  expect(await call()).toBe(false)
})

it('says nothing about a browser that remembers it', async () => {
  await call()
  state.microphone = 'granted'
  expect(await call()).toBe(false)
  expect(await call(true)).toBe(false) // the first question about the camera
  expect(await call(true)).toBe(true)
})

it('says nothing when the browser does not tell', async () => {
  vi.stubGlobal('navigator', {})
  await call()
  expect(await call()).toBe(false)
})

it.each([{ web: false }, { iphone: true }])('says nothing with %j', async (where) => {
  Object.assign(at, where)
  await call()
  expect(await call()).toBe(false)
})
