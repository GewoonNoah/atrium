import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/http'
import type { MailMessage } from '@/api/mail'
import { setClient } from '@/api/session'

vi.mock('@/lib/sound', () => ({ playSound: () => undefined, SOUNDS: [] }))
const notify = vi.fn()
const clearNotification = vi.fn()
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', Object.assign(globalThis, { atrium: { notify, clearNotification } }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => false })
const { useStore } = await import('./index')

let server: MailMessage[] = []
const mail = (n: number, patch: Partial<MailMessage> = {}): MailMessage => ({
  id: `m${n}`,
  mailbox_id: 'b1',
  folder_id: 'f-inbox',
  subject: `Mail ${n}`,
  from: { name: 'Noor', email: 'noor@example.com' },
  date: 10_000 - n,
  snippet: '',
  unread: true,
  starred: false,
  has_files: false,
  ...patch,
})
const api = {
  list: vi.fn(async () => ({ messages: server, more: false })),
  setUnread: vi.fn(async () => undefined),
  unread: vi.fn(async (ids: string[]) =>
    ids.filter((id) => server.some((m) => m.id === id && m.unread)),
  ),
}
setClient({ mail: api } as unknown as AtriumClient)
const get = () => useStore.getState()
const event = (type: string, data: unknown) => get().mailEvent({ seq: 1, type, data }, false)

describe('notifications of mail that was read', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    server = []
  })
  afterEach(() => vi.useRealTimers())
  const arrives = (...list: MailMessage[]) => {
    server.push(...list)
    event('mail.new', { mailbox_id: 'b1', notify: true, messages: list })
  }
  const changes = async (change: () => void) => {
    change()
    event('mail.changed', { mailbox_id: 'b1' })
    await vi.advanceTimersByTimeAsync(2000)
  }
  const reads = (id: string) => () => {
    server = server.map((m) => (m.id === id ? { ...m, unread: false } : m))
  }

  it('takes one away once it was read on another screen', async () => {
    arrives(mail(11))
    await changes(() => undefined)
    api.unread.mockRejectedValueOnce(new Error('offline'))
    await changes(reads('m11'))
    expect(clearNotification).not.toHaveBeenCalled()
    await changes(() => undefined)
    expect(clearNotification).toHaveBeenCalledExactlyOnceWith('mail:m11')
    api.unread.mockClear()
    await changes(() => undefined)
    expect(api.unread).not.toHaveBeenCalled()
  })

  it('takes one about more mails away when all of them were read or are gone', async () => {
    arrives(mail(12), mail(13))
    await changes(reads('m12'))
    expect(clearNotification).not.toHaveBeenCalled()
    await changes(() => (server = server.filter((m) => m.id !== 'm13')))
    expect(clearNotification).toHaveBeenCalledExactlyOnceWith('mailbox:b1')
  })

  it('goes by the count of a web mailbox when that is all there is', async () => {
    const page = (unread: number) => get().mailWebState({ id: 'w1', status: 'ready', unread })
    const box = { id: 'w1', kind: 'web', name: 'Work', notify: true, position: 1, unread: 0 }
    event('mail.mailbox', box)
    page(5)
    page(7)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: '2 new mails' }))
    page(6)
    await vi.advanceTimersByTimeAsync(2000)
    expect(clearNotification).not.toHaveBeenCalled()
    page(5)
    await vi.advanceTimersByTimeAsync(2000)
    expect(clearNotification).toHaveBeenCalledExactlyOnceWith('mailbox:w1')
  })

  it('leaves one of mail that a rule marked as read', async () => {
    arrives(mail(14, { unread: false }))
    await changes(() => undefined)
    expect(clearNotification).not.toHaveBeenCalled()
  })
})
