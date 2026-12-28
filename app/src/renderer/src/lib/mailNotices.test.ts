import { afterEach, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/http'
import type { Mailbox } from '@/api/mail'
import { setClient } from '@/api/session'
import { clearReadMail } from './mailNotices'

vi.stubGlobal('window', {})
afterEach(() => vi.clearAllMocks())

const note = (tag: string, data: unknown = { chat: '', mail: tag }) => ({
  tag,
  data,
  close: vi.fn(),
})
const unread = vi.fn(async (ids: string[]) => ids.filter((id) => id.startsWith('new')))
setClient({ mail: { unread } } as unknown as AtriumClient)

function browserShows(...notes: ReturnType<typeof note>[]): void {
  const getNotifications = async (q?: { tag: string }) => notes.filter((n) => !q || n.tag === q.tag)
  vi.stubGlobal('navigator', {
    serviceWorker: { getRegistration: async () => ({ getNotifications }) },
  })
}

it('takes away what a browser still shows of mail that was read', async () => {
  const gone = [
    note('mail:read'),
    note('mailbox:b1', { mail: 'mailbox:b1', ids: ['read1', 'read2'] }),
    note('mailbox:b2'), // too long for its ids, and nothing there is unread
  ]
  const stay = [
    note('mail:new'),
    note('mailbox:b3', { mail: 'mailbox:b3', ids: ['read1', 'new1'] }),
    note('mailbox:b4'),
    note('chat', { chat: 'chat', mail: '' }),
    note('atrium', null),
  ]
  browserShows(...gone, ...stay)
  const boxes = [
    { id: 'b1', unread: 9 },
    { id: 'b2', unread: 0 },
    { id: 'b4', unread: 1 },
  ] as Mailbox[]
  await clearReadMail(() => boxes)
  for (const n of gone) expect(n.close, n.tag).toHaveBeenCalledOnce()
  for (const n of stay) expect(n.close, n.tag).not.toHaveBeenCalled()
})

it('asks nothing when no mail is shown', async () => {
  browserShows(note('chat', { chat: 'chat', mail: '' }))
  await clearReadMail(() => [])
  expect(unread).not.toHaveBeenCalled()
})
