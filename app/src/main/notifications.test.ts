import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(
  () =>
    [] as {
      options: Record<string, unknown>
      close: () => void
      on_: Record<string, () => void>
    }[],
)
vi.mock('electron', () => ({
  nativeImage: { createFromDataURL: (url: string) => url },
  Notification: class {
    close = vi.fn()
    show = vi.fn()
    on_: Record<string, () => void> = {}
    constructor(readonly options: Record<string, unknown>) {
      made.push(this)
    }
    on(event: string, listener: () => void): void {
      this.on_[event] = listener
    }
  },
}))
const { Notifications, parseNotification } = await import('./notifications')

const note = (chatId: string, body = 'Hi') => ({ title: 'Sanne', body, chatId, tag: chatId })

let folder = ''
beforeEach(() => {
  made.splice(0)
  folder = mkdtempSync(join(tmpdir(), 'atrium-notices-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

describe('Notifications', () => {
  it('gives a chat one place, whatever the length of its id', () => {
    const all = new Notifications(folder)
    const long = 'c'.repeat(300)
    for (const id of [long, long, 'other', '', '']) all.show(note(id), () => undefined)
    const ids = made.map((n) => n.options.id as string)
    expect(ids[0]).toBe(ids[1])
    expect(new Set(ids).size).toBe(4)
    expect(ids.every((id) => id.length <= 64)).toBe(true)
  })

  it('takes away the newest one of a chat that was read', () => {
    vi.stubEnv('OMARCHY_PATH', '')
    const all = new Notifications(folder)
    all.show(note('c'), () => undefined)
    all.show(note('c', 'More'), () => undefined)
    all.clear('c')
    all.clear('unknown')
    expect(made[1]?.close).toHaveBeenCalledTimes(1)
    vi.unstubAllEnvs()
  })

  it('takes away all messages of a chat that was read, and no others', () => {
    vi.stubEnv('OMARCHY_PATH', '')
    const all = new Notifications(folder)
    for (const tag of ['c#m1', 'c#m2', 'c2#m1', 'reminder:c'])
      all.show({ ...note('c'), tag }, () => undefined)
    expect(new Set(made.map((n) => n.options.id)).size).toBe(4)
    all.clear('c')
    expect(made.map((n) => vi.mocked(n.close).mock.calls.length)).toEqual([1, 1, 0, 0])
    vi.unstubAllEnvs()
  })

  it('leaves those of Omarchy clickable, which stay on the screen after they were closed', () => {
    const real = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux' })
    vi.stubEnv('OMARCHY_PATH', '/usr/share/omarchy')
    try {
      const open = vi.fn()
      const all = new Notifications(folder)
      all.show(note('c'), open)
      all.show(note('c', 'More'), open)
      all.clear('c')
      expect(made.map((n) => n.close)).toSatisfy((closes: ReturnType<typeof vi.fn>[]) =>
        closes.every((close) => close.mock.calls.length === 0),
      )
      made[0]?.on_.click?.()
      expect(open).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllEnvs()
      Object.defineProperty(process, 'platform', { value: real })
    }
  })

  it('opens what was clicked', () => {
    const open = vi.fn()
    new Notifications(folder).show(note('c'), open)
    made[0]?.on_.click?.()
    expect(open).toHaveBeenCalledTimes(1)
  })
})

describe('a photo that somebody sent', () => {
  const photo = 'data:image/jpeg;base64,/9j/'
  const icon = 'data:image/png;base64,AAAA'
  const real = process.platform
  const on = (platform: string) => Object.defineProperty(process, 'platform', { value: platform })
  afterEach(() => on(real))

  it('is large on Windows, from a file that goes when the chat is read', () => {
    on('win32')
    mkdirSync(join(folder, 'old'))
    writeFileSync(join(folder, 'old', 'x.jpg'), 'of the last time')
    const all = new Notifications(folder)
    all.show({ ...note('c', 'A < B & "C"\u0001\ud800'), photo, icon }, () => undefined)
    const xml = String(made[0]?.options.toastXml)
    expect(xml).toContain('<text>A &lt; B &amp; &quot;C&quot;\ufffd</text>')
    const file = /placement="hero" src="([^"]+)"/.exec(xml)?.[1] ?? ''
    expect(readFileSync(fileURLToPath(file))).toEqual(Buffer.from('/9j/', 'base64'))
    expect(xml).toMatch(/appLogoOverride.*icon\.png/)
    all.show({ ...note('c', 'More'), photo }, () => undefined)
    const [chat, ...others] = readdirSync(folder)
    expect(others).toEqual([])
    expect(readdirSync(join(folder, chat ?? ''))).toHaveLength(1)
    all.clear('c')
    expect(readdirSync(folder)).toEqual([])
  })

  it('leaves the notification without it when Windows does not take it', () => {
    on('win32')
    new Notifications(folder).show({ ...note('c'), photo, icon }, () => undefined)
    made[0]?.on_.failed?.()
    expect(made).toHaveLength(2)
    expect(made[1]?.options).toMatchObject({ body: 'Hi', icon })
    expect(made[1]?.options).not.toHaveProperty('toastXml')
  })

  it('is the picture on a Mac', () => {
    on('darwin')
    new Notifications(folder).show({ ...note('c'), photo, icon }, () => undefined)
    expect(made[0]?.options.icon).toBe(photo)
  })
})

describe('parseNotification', () => {
  it('only takes a picture that is one', () => {
    const icon = 'data:image/png;base64,AAAA'
    expect(parseNotification({ ...note('c'), icon })?.icon).toBe(icon)
    expect(parseNotification({ ...note('c'), icon: 'file:///C:/x.png' })?.icon).toBeUndefined()
  })
  it('only takes a photo that is one', () => {
    const photo = 'data:image/jpeg;base64,AAAA'
    expect(parseNotification({ ...note('c'), photo })?.photo).toBe(photo)
    expect(parseNotification({ ...note('c'), photo: 'https://x.example/a.jpg' })?.photo).toBe(
      undefined,
    )
  })
  it('refuses what is no notification', () => {
    expect(parseNotification(null)).toBeNull()
    expect(parseNotification({ title: 1, body: '', chatId: '' })).toBeNull()
  })
})
