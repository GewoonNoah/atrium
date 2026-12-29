import { beforeEach, describe, expect, it, vi } from 'vitest'
import { random, toBase64 } from './crypto'

const OLD = 'https://old.example.org'
const NEW = 'https://new.example.org'
const mail = vi.hoisted(() => ({
  files: 0,
  pages: {} as Record<string, string>,
  put: vi.fn(() => Promise.resolve()),
}))
const drafts = vi.hoisted(() => ({ list: [] as { files: unknown[] }[] }))
vi.mock('@/lib/mailFiles', () => ({
  keptMail: () => Promise.resolve({ files: mail.files, pages: mail.pages }),
  putMailPages: mail.put,
  clearMailStore: () => Promise.resolve(),
}))
vi.mock('@/lib/chatPictures', () => ({ clearChatPictures: () => Promise.resolve() }))
vi.mock('@/lib/gifPreviews', () => ({ clearGifPreviews: () => Promise.resolve() }))
vi.mock('@/store', () => ({ useStore: { getState: () => ({ mail: { drafts: drafts.list } }) } }))
vi.mock('./account', () => ({
  authInfo: () => Promise.resolve({ method: 'password', moved: { from: OLD, to: NEW } }),
}))
vi.mock('./push', () => ({
  pushState: () => Promise.resolve({ on: true, preview: false, mail: true, events: true }),
}))

/** As in a browser: what is stored are properties, so that `{ ...localStorage }` has it. */
class Box {
  getItem(k: string): string | null {
    return (this as unknown as Record<string, string>)[k] ?? null
  }
  setItem(k: string, v: string): void {
    ;(this as unknown as Record<string, string>)[k] = v
  }
  removeItem(k: string): void {
    delete (this as unknown as Record<string, string>)[k]
  }
  clear(): void {
    for (const k of Object.keys(this)) this.removeItem(k)
  }
}

const boxes = { [OLD]: [new Box(), new Box()], [NEW]: [new Box(), new Box()] }
let left: string | null

/** One tab that opens an address, with what the browser keeps for it. */
function open(address: string): void {
  const url = new URL(address)
  const [local, tab] = boxes[url.origin as typeof OLD] ?? []
  left = null
  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('sessionStorage', tab)
  vi.stubGlobal('location', {
    origin: url.origin,
    hash: url.hash,
    pathname: '/',
    search: url.search,
    replace: (to: string) => (left = to),
  })
}

vi.stubGlobal('history', { replaceState: () => undefined })
vi.stubGlobal('window', { dispatchEvent: () => true })
vi.stubGlobal('navigator', {})

const { canOfferPasskey, goOnMoving, startMove, takeArrival } = await import('./move')
const { chooseComputer, chosenComputer, followNewAddress, loadSession, saveSession } =
  await import('./session')

const session = { token: 't', deviceId: 'd', userId: 'u', name: 'devon', dataKey: random(32) }

/** Follows the tab until it stays somewhere. */
async function follow(): Promise<string[]> {
  const steps: string[] = []
  while (left) {
    const to = left
    steps.push(to)
    open(to)
    if (to.includes('#move-')) await goOnMoving()
  }
  return steps
}

beforeEach(() => {
  for (const box of Object.values(boxes).flat()) box.clear()
  Object.assign(mail, { files: 0, pages: { m1: '<b>Hi</b>' } })
  mail.put.mockClear()
  drafts.list = []
  open(OLD)
})

describe('moving to the new address', () => {
  for (const stay of [true, false])
    it(`takes everything along and leaves nothing (stay: ${stay})`, async () => {
      saveSession(session, stay)
      chooseComputer('pc')
      localStorage.setItem('atrium.prefs', '{"theme":"dark"}')
      localStorage.setItem('atrium.web.copy', 'large')
      localStorage.setItem('atrium.lock', '{"v":1,"pass":"ab","bio":"here"}')
      await startMove()
      const steps = await follow()

      expect(steps.map((s) => s.replace(/=.*/, ''))).toEqual([
        `${NEW}/#move-ask`,
        `${OLD}/#move-key`,
        `${NEW}/#move-take`,
        `${OLD}/#move-done`,
        `${NEW}/`,
      ])
      expect(steps.join()).not.toContain(toBase64(session.dataKey).slice(0, 20))
      expect(loadSession()).toEqual(session)
      expect(chosenComputer()).toBe('pc')
      expect(localStorage.getItem('atrium.web.session') !== null).toBe(stay)
      expect(localStorage.getItem('atrium.prefs')).toBe('{"theme":"dark"}')
      expect(localStorage.getItem('atrium.web.copy')).toBeNull()
      expect(localStorage.getItem('atrium.lock')).toBe('{"v":1,"pass":"ab","bio":""}')
      expect(mail.put).toHaveBeenCalledWith({ m1: '<b>Hi</b>' })
      expect(canOfferPasskey()).toBe(true)
      expect(takeArrival()).toEqual({ push: { preview: false, mail: true, events: true } })
      expect(takeArrival()).toBeNull()

      open(`${OLD}/#chat=1`)
      expect({ ...localStorage }).toEqual({ 'atrium.web.moved': NEW })
      expect({ ...sessionStorage }).toEqual({})
      expect(followNewAddress()).toBe(true)
      expect(left).toBe(`${NEW}/#chat=1`)
      open(`${OLD}/#sign-in`)
      expect(followNewAddress()).toBe(false)
    })

  it('does not start while a mail has files', async () => {
    saveSession(session, true)
    drafts.list = [{ files: [1] }]
    await expect(startMove()).rejects.toThrow('has files')
    expect(left).toBeNull()
  })

  it('leaves who is signed in on the new address alone', async () => {
    saveSession(session, true)
    await startMove()
    boxes[NEW]?.[0]?.setItem(
      'atrium.web.session',
      JSON.stringify({ ...session, token: 'other', dataKey: toBase64(session.dataKey) }),
    )
    await follow()
    expect(loadSession()?.token).toBe('other')
    open(OLD)
    expect(loadSession()?.token).toBe('t')
  })
})

describe('a link from somebody else', () => {
  it('gets no sign-in', async () => {
    saveSession(session, true)
    open(`${OLD}/#move-key=abc.${'A'.repeat(43)}`)
    expect(await goOnMoving()).toBe(false)
    expect(left).toBeNull()
  })

  it('does not make the old address forget', async () => {
    saveSession(session, true)
    open(`${OLD}/#move-done=abc`)
    expect(await goOnMoving()).toBe(false)
    expect(loadSession()?.token).toBe('t')
  })

  it('brings no sign-in', async () => {
    open(`${NEW}/#move-take=abc.${'A'.repeat(200)}`)
    expect(await goOnMoving()).toBe(false)
    open(`${NEW}/#move-ask=abc`)
    await goOnMoving()
    open(`${NEW}/#move-take=abc.${'A'.repeat(200)}`)
    expect(await goOnMoving()).toBe(false)
    expect(loadSession()).toBeNull()
  })
})
