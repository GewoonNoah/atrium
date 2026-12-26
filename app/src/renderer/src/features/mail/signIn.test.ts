import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mailbox } from '@/api/mail'

const state = vi.hoisted(() => ({
  openDialog: vi.fn(),
  openMailboxPage: vi.fn(),
  showToast: vi.fn(),
}))
const web = vi.hoisted(() => ({ isWebVersion: false }))
vi.mock('@/store', () => ({ useStore: { getState: () => state } }))
vi.mock('@/lib/web', () => web)

const { signInAtBox } = await import('./signIn')

const box = (provider: string, kind: Mailbox['kind']): Mailbox =>
  ({ id: 'm1', provider, kind, email: 'anna@example.com' }) as Mailbox

describe('signInAtBox', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    web.isWebVersion = false
  })

  it('goes to Microsoft for a mailbox of Microsoft, also when that mailbox is open already', () => {
    signInAtBox(box('microsoft', 'imap'))
    expect(state.openDialog).toHaveBeenCalledWith({ type: 'mail-signin', id: 'm1' })
    expect(state.openMailboxPage).not.toHaveBeenCalled()
  })

  it('asks for the new password of other mailboxes', () => {
    signInAtBox(box('gmail', 'imap'))
    expect(state.openDialog).toHaveBeenCalledWith({ type: 'mail-edit', id: 'm1' })
  })

  it('opens the page of a web mailbox', () => {
    signInAtBox(box('outlook', 'web'))
    expect(state.openMailboxPage).toHaveBeenCalledWith('m1')
    expect(state.openDialog).not.toHaveBeenCalled()
  })

  it('says in the browser that it happens on the computer', () => {
    web.isWebVersion = true
    signInAtBox(box('microsoft', 'imap'))
    signInAtBox(box('outlook', 'web'))
    expect(state.showToast).toHaveBeenCalledTimes(2)
    expect(state.openDialog).not.toHaveBeenCalled()
    expect(state.openMailboxPage).not.toHaveBeenCalled()
  })
})
