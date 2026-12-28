import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/http'
import type { Mailbox, MailBody, MailQuery } from '@/api/mail'
import { setClient } from '@/api/session'

vi.mock('@/lib/web', () => ({ isWebVersion: true }))
vi.mock('@/lib/sound', () => ({ playSound: () => undefined, SOUNDS: [] }))
const openWindow = vi.fn()
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', Object.assign(globalThis, { open: openWindow }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })
const { useStore } = await import('./index')
const { useHome } = await import('@/lib/home')
const { answerMail } = await import('@/features/mail/compose')

const box = (id: string, patch: Partial<Mailbox> = {}): Mailbox => ({
  ...{ id, kind: 'web', provider: 'outlook', name: id, email: `${id}@example.com` },
  ...{
    position: 1,
    notify: true,
    state: 'web',
    unread: 0,
    url: 'https://outlook.office.com/mail/',
  },
  ...patch,
})
const body: MailBody = {
  ...{ id: 'web:w1:k', mailbox_id: 'w1', folder_id: '', subject: 'Plan', date: 1000, snippet: '' },
  ...{ from: { email: 'ann@example.com' }, to: [{ email: 'w1@example.com' }], text: 'Hello' },
  cc: [{ email: 'bob@example.com' }],
  attachments: [{ part: '1', name: 'plan.pdf', type: 'application/pdf', size: 5, inline: false }],
  ...{ unread: false, starred: false, has_files: false, has_html: false, remote_images: false },
}
const list = vi.fn(async (_: MailQuery) => ({ messages: [], more: false }))
const refresh = vi.fn(async (_: MailQuery) => undefined)

describe('web mailboxes in a browser', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setClient({
      mail: {
        ...{ list, refresh, folders: async () => [], overview: async () => null },
        get: async () => body,
        peek: async () => body,
        signature: async () => ({ text: '', signs: true }),
      },
    } as unknown as AtriumClient)
    const boxes = [box('w1'), box('g1', { provider: 'gmail-web' })]
    useStore.setState((s) => ({
      mail: { ...s.mail, boxes, loaded: true, drafts: [], composing: null, page: null },
    }))
  })
  it('lists a mailbox and its folders, and asks for what is new', () => {
    useStore.getState().openMail({ mailbox: 'w1', folder: 'Inbox > Ann' })
    const place = { mailbox: 'w1', folder: 'Inbox > Ann' }
    expect(list).toHaveBeenCalledWith(expect.objectContaining(place))
    expect(refresh).toHaveBeenCalledWith(expect.objectContaining(place))
    // A search goes through the whole mailbox.
    useStore.getState().setMailSearch('plan')
    expect(list.mock.lastCall?.[0]).toMatchObject({ mailbox: 'w1', folder: undefined, q: 'plan' })
  })
  it('gets mail that is only counted, and then reads the list with all inboxes', async () => {
    useStore.getState().openMail({ mailbox: null, folder: null })
    list.mockClear()
    refresh.mockRejectedValueOnce(new Error('The page did not answer'))
    await useStore.getState().fetchWebMail(['w1', 'g1'])
    expect(refresh.mock.calls.map(([query]) => query)).toEqual([
      { mailbox: 'w1' },
      { mailbox: 'g1' },
    ])
    expect(list).toHaveBeenCalledOnce()
  })
  it('checks every mailbox when somebody asks in all inboxes, and names the ones that failed', async () => {
    const own = { ...box('i1'), kind: 'imap', state: 'connected' } as Mailbox
    const locked = { ...own, id: 'i2', name: 'i2', state: 'needs_password' } as Mailbox
    useStore.setState((s) => ({ mail: { ...s.mail, boxes: [...s.mail.boxes, own, locked] } }))
    useStore.getState().openMail({ mailbox: null, folder: null })
    refresh.mockClear()
    refresh.mockImplementation(async ({ mailbox }) => {
      if (mailbox === 'w1') throw new Error('You are signed out')
    })
    const checked = useStore.getState().loadMailList()
    expect(useStore.getState().mail.reading).toBe(useStore.getState().mail.showing)
    await checked
    refresh.mockImplementation(async () => undefined)
    expect(refresh.mock.calls.map(([query]) => query)).toEqual(
      expect.arrayContaining([
        { mailbox: 'w1', check: 1 },
        { mailbox: 'g1', check: 1 },
        { mailbox: 'i1' },
      ]),
    )
    expect(refresh).toHaveBeenCalledTimes(3)
    const { reading, refreshProblem } = useStore.getState().mail
    expect(reading).toBeNull()
    expect(refreshProblem?.message).toBe('Could not check: w1, i2')
  })
  it('leaves Gmail to its page', () => {
    useStore.getState().openMail({ mailbox: 'g1', folder: null })
    expect(list).not.toHaveBeenCalled()
  })
  it('writes an answer here, to the people of the mail', async () => {
    await answerMail('web:w1:k', 'replyAll')
    const [draft] = useStore.getState().mail.drafts
    expect(draft).toMatchObject({
      ...{ mailboxId: 'w1', replyTo: 'web:w1:k', replyAll: true, subject: 'Re: Plan', text: '' },
      ...{ to: [{ email: 'ann@example.com' }], cc: [{ email: 'bob@example.com' }] },
    })
    // The same draft, now only for the sender.
    await answerMail('web:w1:k', 'reply')
    const { drafts } = useStore.getState().mail
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ replyAll: false, cc: [] })
  })
  it('sends a mail on with the files that its page has', async () => {
    await answerMail('web:w1:k', 'forward')
    const [draft] = useStore.getState().mail.drafts
    expect(draft).toMatchObject({ forward: 'web:w1:k', forwardFiles: ['plan.pdf'], text: '' })
  })
  it('says that it reads a folder until the page did', async () => {
    let done = (): void => undefined
    refresh.mockImplementationOnce(() => new Promise((r) => (done = () => r(undefined))))
    useStore.getState().openMail({ mailbox: 'w1', folder: 'Deleted Items' })
    expect(useStore.getState().mail.reading).toBe(useStore.getState().mail.showing)
    done()
    await vi.waitFor(() => expect(useStore.getState().mail.reading).toBeNull())
  })
  it('does not offer to add a mailbox, which only the computer can', () => {
    const start = (): unknown => {
      useStore.setState({ dialog: null, toast: null, view: 'inbox' })
      expect(useStore.getState().startMail({})).toBeNull()
      return useStore.getState().toast
    }
    useHome.setState({ mail: 'here' })
    useStore.setState((s) => ({ mail: { ...s.mail, boxes: [] } }))
    expect(start()).toMatchObject({ text: 'You add a mailbox in Atrium on your computer.' })
    expect(start()).not.toHaveProperty('action.label')
    useStore.setState((s) => ({
      mail: { ...s.mail, boxes: [box('g1', { provider: 'gmail-web' })] },
    }))
    expect(start()).not.toHaveProperty('action.label')
    // Mail is off: its page says how to turn it on.
    useHome.setState({ mail: 'off' })
    expect(start()).toBeNull()
    expect(useStore.getState().view).toBe('mail')
  })
  it('opens the page of the mailbox in the browser itself', () => {
    const place = { mailbox: 'w1', folder: 'Inbox > Ann' }
    useStore.getState().openMail(place)
    useStore.getState().openMailboxPage('w1')
    expect(useStore.getState().mail.view).toMatchObject(place)
    expect(useStore.getState().mail.view.inPage).toBeFalsy()
    useStore.getState().openInPage('web:w1:k')
    expect(openWindow).toHaveBeenCalledTimes(2)
    expect(openWindow).toHaveBeenCalledWith(
      expect.stringContaining('outlook'),
      '_blank',
      'noopener',
    )
  })
})
