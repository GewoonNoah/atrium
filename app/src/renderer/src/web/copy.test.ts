import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/api/types'
import { chat, contact, label } from '@/testing/fixtures'
import type { ListCopy } from '@/store/types'
import type { WebSession } from './session'

class Storage {
  private map = new Map<string, string>()
  getItem = (k: string): string | null => this.map.get(k) ?? null
  setItem = (k: string, v: string): void => void this.map.set(k, v)
  removeItem = (k: string): void => void this.map.delete(k)
  clear = (): void => this.map.clear()
}
vi.stubGlobal('localStorage', new Storage())
vi.stubGlobal('sessionStorage', new Storage())
vi.mock('@/store', () => ({ useStore: {} }))
vi.mock('@/lib/webUpdate', () => ({ ownBuild: { id: 'b1', at: 1 }, reopen: vi.fn() }))
vi.mock('./account', () => ({}))
vi.mock('./runtime', () => ({}))
vi.mock('./home', () => ({}))
vi.mock('./tunnel', () => ({}))
const { keepsCopy, listOf, readCopy, setKeepsCopy, writeCopy } = await import('./copy')
const { chooseComputer, COPY, forgetEverything, saveSession } = await import('./session')

const session: WebSession = {
  token: 't',
  deviceId: 'd',
  userId: 'u',
  name: 'n',
  dataKey: new Uint8Array(32).fill(7),
}
const account = { id: 'a1' } as Account
const preview = (text: string) => ({ sender_name: 'Sanne', is_me: false, text, timestamp: 1 })
const list: ListCopy = {
  accounts: [account],
  chats: [chat('c1', { last_message: preview('see you at eight') })],
  contacts: [],
  labels: [],
}

beforeEach(() => {
  vi.useRealTimers()
  forgetEverything()
  saveSession(session, true)
  chooseComputer('h1')
})

describe('the copy of the chat list', () => {
  it('is only made when the person wants it', () => {
    writeCopy(session, 'h1', list)
    expect(localStorage.getItem(COPY)).toBeNull()
    setKeepsCopy(true)
    writeCopy(session, 'h1', list)
    expect(readCopy(session, 'h1')).toMatchObject(list)
    setKeepsCopy(false)
    expect(localStorage.getItem(COPY)).toBeNull()
  })

  it('is never made for a sign-in that ends with the tab', () => {
    setKeepsCopy(true)
    forgetEverything()
    saveSession(session, false)
    setKeepsCopy(true)
    expect(keepsCopy()).toBe(false)
    writeCopy(session, 'h1', list)
    expect(localStorage.getItem(COPY)).toBeNull()
  })

  it('cannot be read as it is, or with another key or for another computer', () => {
    setKeepsCopy(true)
    writeCopy(session, 'h1', list)
    const kept = localStorage.getItem(COPY) ?? ''
    expect(atob(kept)).not.toContain('eight')
    expect(readCopy({ ...session, dataKey: new Uint8Array(32) }, 'h1')).toBeNull()
    expect(localStorage.getItem(COPY)).toBeNull()
    localStorage.setItem(COPY, kept)
    expect(readCopy(session, 'h2')).toBeNull()
  })

  it('goes after a week, on signing out and with another computer', () => {
    setKeepsCopy(true)
    writeCopy(session, 'h1', list)
    vi.useFakeTimers({ now: Date.now() + 8 * 24 * 60 * 60_000 })
    expect(readCopy(session, 'h1')).toBeNull()
    writeCopy(session, 'h1', list)
    chooseComputer('h1')
    expect(localStorage.getItem(COPY)).not.toBeNull()
    chooseComputer('h2')
    expect(localStorage.getItem(COPY)).toBeNull()
    writeCopy(session, 'h2', list)
    forgetEverything()
    expect(localStorage.getItem(COPY)).toBeNull()
  })

  it('has the newest chats with who is in them, and no words that disappear', () => {
    const many = Array.from({ length: 150 }, (_, i) => chat(`c${i}`, { last_activity_at: i }))
    const pinned = chat('p', { pinned: true, last_activity_at: 0, contact_id: 'x' })
    const gone = chat('g', {
      last_activity_at: 999,
      disappearing: 60,
      last_message: preview('psst'),
      last_reaction: { sender_name: 'S', is_me: false, key: '👍', text: 'psst', timestamp: 2 },
    })
    const away = chat('z', { archived: true, last_activity_at: 9999 })
    const all = [...many, pinned, gone, away]
    const made = listOf({
      accounts: { a1: account },
      chats: Object.fromEntries(all.map((c) => [c.id, c])),
      contacts: { x: contact('x'), y: contact('y') },
      labels: { l: label('l') },
    })
    expect(made.chats).toHaveLength(100)
    expect(made.chats.slice(0, 3).map((c) => c.id)).toEqual(['p', 'g', 'c149'])
    expect(JSON.stringify(made)).not.toContain('psst')
    expect(made.contacts.map((c) => c.id)).toEqual(['x'])
  })
})
