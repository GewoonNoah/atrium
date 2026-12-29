import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/http'
import { addDays } from '@/lib/time'
import type { Mailbox, MailBody, MailFolder, MailMessage, MailQuery } from '@/api/mail'
import type { Chat } from '@/api/types'
import { setClient } from '@/api/session'
import { inboxKeys, mailBeside } from './selectors'

vi.mock('@/lib/sound', () => ({ playSound: () => undefined, SOUNDS: [] }))
const notify = vi.fn()
const mailWebOpen = vi.fn()
const mailWebRun = vi.fn(async (): Promise<unknown> => ({ messages: [] }))
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', Object.assign(globalThis, { atrium: { notify, mailWebRun, mailWebOpen } }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
let focused = false
vi.stubGlobal('document', { hasFocus: () => focused })
const { useStore } = await import('./index')
const { useNotices } = await import('@/lib/notices')

const box = (id: string, patch: Partial<Mailbox> = {}): Mailbox => ({
  id,
  kind: 'imap',
  provider: 'imap',
  name: id,
  email: `${id}@example.com`,
  position: 1,
  notify: true,
  state: 'connected',
  unread: 0,
  ...patch,
})
const folders: MailFolder[] = (['inbox', 'archive', 'junk', 'trash'] as const).map((role) => ({
  id: `f-${role}`,
  mailbox_id: 'b1',
  name: role,
  role,
  unread: 0,
  total: 0,
}))

/** A small core: moved mail gets a new id, as on a real server. */
let server: MailMessage[]
let moves = 0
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
const list = async (q: MailQuery) => {
  const all = server
    .filter((m) => m.folder_id === (q.folder ?? 'f-inbox') && (!q.unread || m.unread))
    .filter((m) => !q.q || m.subject.includes(q.q))
    .filter((m) => q.before === undefined || m.date < q.before)
    .sort((a, b) => b.date - a.date)
  const limit = q.limit ?? 50
  return { messages: all.slice(0, limit).map((m) => ({ ...m })), more: all.length > limit }
}
const api = {
  mailboxes: vi.fn(async () => [box('b1')]),
  folders: vi.fn(async () => folders),
  list: vi.fn(list),
  refresh: vi.fn(async () => undefined),
  older: vi.fn(async () => ({ added: 0 })),
  get: vi.fn(async (id: string) => ({
    ...(server.find((m) => m.id === id) as MailMessage),
    text: 'Hi',
    remote_images: false,
  })),
  peek: vi.fn(async (id: string) => ({
    ...(server.find((m) => m.id === id) as MailMessage),
    text: 'Hi',
    remote_images: false,
  })),
  overview: vi.fn(async () => {
    throw new Error('older core')
  }),
  signature: vi.fn(async () => ({ text: '' })),
  insight: vi.fn(async () => ({ code: { text: '482913' } })),
  snooze: vi.fn(async (ids: string[], until: number) => {
    server = server.map((m) =>
      ids.includes(m.id)
        ? { ...m, snoozed_until: until || undefined, folder_id: until ? 'f-later' : 'f-inbox' }
        : m,
    )
  }),
  mark: vi.fn(async (ids: string[], change: Partial<MailMessage>) => {
    server = server.map((m) => (ids.includes(m.id) ? { ...m, ...change } : m))
  }),
  pictures: vi.fn(async (id: string): Promise<MailBody> => Promise.reject(new Error(id))),
  move: vi.fn(async (ids: string[], to: { role?: string; folder_id?: string }) => {
    moves += 1
    server = server.map((m) =>
      ids.includes(m.id)
        ? { ...m, id: `${m.id}x${moves}`, folder_id: to.folder_id ?? `f-${to.role}` }
        : m,
    )
  }),
  setUnread: vi.fn(async () => undefined),
  finishJob: vi.fn(async () => undefined),
  takeJob: vi.fn(async (_id: string) => undefined),
  logos: vi.fn(async (_: string[]) => ({
    sites: { 'em.shop.nl': 'shop.nl', 'late.nl': 'late.nl' },
    logos: [{ site: 'shop.nl', logo: 'data:shop' }],
  })),
  photos: vi.fn(async (_: string[]) => [{ email: 'noor@org.nl', photo: 'data:noor' }]),
}

const initial = useStore.getState()
const get = () => useStore.getState()
const shown = () => get().mail.lists[get().mail.showing]?.ids ?? []
const event = (type: string, data: unknown, late = false) =>
  get().mailEvent({ seq: 1, type, data }, late)

beforeEach(async () => {
  vi.clearAllMocks()
  focused = false
  server = [mail(1), mail(2), mail(3)]
  setClient({ mail: api } as unknown as AtriumClient)
  useStore.setState(initial, true)
  useStore.setState((s) => ({ mail: { ...s.mail, page: null } }))
  await get().loadMail()
  await vi.waitFor(() => expect(shown()).toHaveLength(3))
  await get().loadMailFolders('b1')
})

describe('mail list', () => {
  it('shows what is known at once when switching, without a request first', async () => {
    get().openMail({ mailbox: 'b1', folder: null })
    await vi.waitFor(() => expect(shown()).toHaveLength(3))
    get().openMail({ mailbox: null, folder: null })
    expect(shown()).toEqual(['m1', 'm2', 'm3'])
  })

  it('keeps the same rows and messages when nothing changed', async () => {
    const before = get().mail
    await get().loadMailList()
    expect(get().mail.messages).toBe(before.messages)
    expect(shown()).toBe(before.lists[before.showing]?.ids)
  })

  it('keeps the old list on screen until a search has an answer', async () => {
    get().setMailSearch('Mail 2')
    expect(shown()).toHaveLength(3)
    await vi.waitFor(() => expect(shown()).toEqual(['m2']))
  })

  it('goes on to the next page and then to the server', async () => {
    server = Array.from({ length: 70 }, (_, i) => mail(i))
    await get().loadMailList()
    await get().loadMoreMail()
    expect(shown()).toHaveLength(70)
    expect(api.older).not.toHaveBeenCalled()
    await get().loadMoreMail()
    expect(api.older).toHaveBeenCalledOnce()
    expect(get().mail.lists[get().mail.showing]?.complete).toBe(true)
  })

  it('leaves an opened mail in the unread list', async () => {
    get().setMailFilter('unread')
    await vi.waitFor(() => expect(shown()).toHaveLength(3))
    get().openMessageMail('m2')
    await vi.waitFor(() => expect(server.find((m) => m.id === 'm2')?.unread).toBe(false))
    await get().loadMailList()
    expect(shown()).toEqual(['m1', 'm2', 'm3'])
  })
})

describe('changing mail', () => {
  it('marks at once and goes back when the core refuses', async () => {
    api.mark.mockRejectedValueOnce(new Error('This mailbox is not connected right now'))
    const done = get().markMail(['m1'], { starred: true })
    expect(get().mail.messages.m1?.starred).toBe(true)
    await done
    expect(get().mail.messages.m1?.starred).toBe(false)
    expect(get().toast?.tone).toBe('error')
  })

  it('is not undone by a list that was read before the core knew', async () => {
    let finish = (): void => undefined
    api.mark.mockImplementationOnce(() => new Promise((r) => (finish = () => r(undefined))))
    const done = get().markMail(['m1'], { unread: false })
    await get().loadMailList()
    expect(get().mail.messages.m1?.unread).toBe(false)
    finish()
    await done
  })

  describe('the count', () => {
    const unread = () => get().mail.boxes.find((b) => b.id === 'b1')?.unread
    const core = (n: number) => api.mailboxes.mockResolvedValue([box('b1', { unread: n })])
    const later = () => {
      let finish = (): void => undefined
      const answer = new Promise<undefined>((r) => (finish = () => r(undefined)))
      return { answer, finish: () => finish() }
    }
    beforeEach(() => event('mail.mailbox', box('b1', { unread: 3 })))
    afterEach(() => api.mailboxes.mockImplementation(async () => [box('b1')]))

    it('goes down at once, and not up again while other mail is still being marked', async () => {
      const [one, two] = [later(), later()]
      api.mark.mockReturnValueOnce(one.answer).mockReturnValueOnce(two.answer)
      const first = get().markMail(['m1'], { unread: false })
      expect(unread()).toBe(2)
      const second = get().markMail(['m2'], { unread: false })
      expect(unread()).toBe(1)
      core(2)
      event('mail.mailbox', box('b1', { unread: 2 }))
      one.finish()
      await first
      expect(unread()).toBe(1)
      event('mail.mailbox', box('b1', { unread: 3 })) // new mail
      expect(unread()).toBe(2)
      core(2)
      two.finish()
      await second
      await vi.waitFor(() => expect(api.mailboxes).toHaveBeenCalledTimes(3))
      expect(unread()).toBe(2)
      // From here on the core decides again.
      await Promise.resolve()
      event('mail.mailbox', box('b1', { unread: 0 }))
      expect(unread()).toBe(0)
    })

    it('comes back when the core refuses', async () => {
      core(3)
      api.mark.mockRejectedValueOnce(new Error('This mailbox is not connected right now'))
      const done = get().markMail(['m1', 'm2'], { unread: false })
      expect(unread()).toBe(1)
      await done
      await vi.waitFor(() => expect(unread()).toBe(3))
    })

    it('goes up once for mail that is marked as unread', async () => {
      const job = later()
      server = [mail(1, { unread: false }), mail(2), mail(3)]
      await get().loadMailList()
      api.mark.mockReturnValueOnce(job.answer)
      const done = get().markMail(['m1'], { unread: true })
      expect(unread()).toBe(4)
      event('mail.mailbox', box('b1', { unread: 4 }))
      expect(unread()).toBe(4)
      core(4)
      job.finish()
      await done
    })

    it('goes down for unread mail that leaves the inbox, and not for a star', async () => {
      const job = later()
      api.move.mockReturnValueOnce(job.answer)
      const done = get().moveMail(['m1', 'm2'], { role: 'archive' })
      expect(unread()).toBe(1)
      core(1)
      job.finish()
      await done
      await vi.waitFor(() => expect(api.mailboxes).toHaveBeenCalledTimes(2))
      const star = get().markMail(['m3'], { starred: true })
      expect(unread()).toBe(1)
      await star
    })
  })

  it('archives, opens the next one and puts it back, also with a new id', async () => {
    get().openMessageMail('m2')
    const done = get().moveMail(['m2'], { role: 'archive' })
    expect(shown()).toEqual(['m1', 'm3'])
    expect(get().mail.openId).toBe('m3')
    await done
    get().toast?.undo?.()
    await vi.waitFor(() => expect(server.filter((m) => m.folder_id === 'f-inbox')).toHaveLength(3))
    await vi.waitFor(() => expect(shown()).toHaveLength(3))
    expect(get().toast?.text).toBe('Put back')
  })

  it('tells a mail that is here already that it is in junk now, and back', async () => {
    await get().loadMailBody('m1')
    await get().moveMail(['m1'], { role: 'junk' })
    expect(get().mail.bodies.m1).toMatchObject({ text: 'Hi', junk: true })
    get().toast?.undo?.()
    await vi.waitFor(() => expect(get().toast?.text).toBe('Put back'))
    expect(get().mail.bodies.m1?.junk).toBeFalsy()
  })

  it('brings mail back in the list when a move fails', async () => {
    api.move.mockRejectedValueOnce(new Error('No'))
    await get().moveMail(['m1', 'm2'], { role: 'trash' })
    expect(shown()).toEqual(['m1', 'm2', 'm3'])
    expect(get().toast).toMatchObject({ tone: 'error', text: 'No' })
  })

  it('does not move what is there already', async () => {
    await get().moveMail(['m1'], { role: 'inbox' })
    expect(api.move).not.toHaveBeenCalled()
  })
})

describe('putting mail off', () => {
  const tomorrow = addDays(Date.now(), 1)

  it('takes it out of the inbox at once, opens the next one and puts it back', async () => {
    get().openMessageMail('m1')
    const done = get().snoozeMail(['m1'], tomorrow)
    expect(shown()).toEqual(['m2', 'm3'])
    expect(get().mail.openId).toBe('m2')
    await done
    expect(get().toast?.text).toMatch(/^Comes back tomorrow at/)
    get().toast?.undo?.()
    await vi.waitFor(() => expect(shown()).toEqual(['m1', 'm2', 'm3']))
    expect(api.snooze).toHaveBeenLastCalledWith(['m1'], 0)
  })

  it('stays where it is when the core refuses', async () => {
    api.snooze.mockRejectedValueOnce(new Error('Only mail in the inbox can be snoozed'))
    await get().snoozeMail(['m1'], tomorrow)
    expect(shown()).toEqual(['m1', 'm2', 'm3'])
    expect(get().mail.leaving).toEqual([])
    expect(get().toast?.tone).toBe('error')
  })
})

describe('loading ahead', () => {
  it('does not count as opening, until somebody looks', async () => {
    await get().loadMailBody('m2')
    expect(api.peek).toHaveBeenCalledWith('m2')
    expect(api.get).not.toHaveBeenCalled()
    get().openMessageMail('m2')
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('m2'))
    get().openMessageMail('m2')
    expect(api.get).toHaveBeenCalledOnce()
  })
})

describe('one folder of all mailboxes', () => {
  it('lists it, and goes back to all inboxes', async () => {
    get().openMail({ mailbox: null, folder: null, role: 'trash' })
    await vi.waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'trash' })),
    )
    expect(api.refresh).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'trash' }))
    const trash = get().mail.showing
    get().openMail({ mailbox: null, folder: null })
    expect(get().mail.view.role).toBeUndefined()
    expect(get().mail.showing).not.toBe(trash)
  })
})

describe('the pages of mail', () => {
  it('starts on all inboxes, and a mail or a page goes somewhere else', () => {
    expect(initial.mail).toMatchObject({ page: null, view: { mailbox: null, folder: null } })
    get().openMailLink('mail:page:outbox')
    expect(get().mail.page).toBe('outbox')
    get().openMailLink('mail:m3')
    expect(get().mail).toMatchObject({ page: null, openId: 'm3' })
  })

  it('opens a mail of the Today of chats and mail in the mail screen', () => {
    get().openMail({ mailbox: null, folder: null })
    get().setView('today')
    get().adoptMail([mail(1)])
    get().openMessageMail('m1')
    expect(get().view).toBe('mail')
    expect(get().mail).toMatchObject({ page: 'today', openId: 'm1' })
  })

  it('closes a mail that is archived from a page instead of opening the next', async () => {
    get().openMailPage('today')
    get().adoptMail([mail(1)])
    get().openMessageMail('m1')
    await get().moveMail(['m1'], { role: 'archive' })
    expect(get().mail).toMatchObject({ page: 'today', openId: null })
    expect(get().mail.leaving).toContain('m1')
  })

  it('says when a planned mail needs somebody, but not again after a reconnect', () => {
    const planned = { id: 'o1', mailbox_id: 'b1', state: 'unsure', mail: { subject: 'Offer' } }
    event('mail.outbox', { ...planned, state: 'waiting' })
    event('mail.outbox', planned, true)
    expect(notify).not.toHaveBeenCalled()
    event('mail.outbox', planned)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Offer', chatId: 'mail:page:outbox' }),
    )
  })

  it('says once that an agent prepared a mail, and keeps what was typed when it is gone', () => {
    const review = {
      id: 'o2',
      mailbox_id: 'b1',
      state: 'review',
      rev: 1,
      mail: { subject: 'Test' },
    }
    event('mail.outbox', review)
    event('mail.outbox', { ...review, rev: 2 })
    expect(notify).toHaveBeenCalledTimes(1)
    const planned = { id: 'o2', rev: 2, at: 0, waiting: false, review: true, files: [], keep: [] }
    const seen = get().startMail({ mailboxId: 'b1', text: 'a', planned }) ?? ''
    const typed = get().startMail({ mailboxId: 'b1', text: 'a', planned }) ?? ''
    get().patchDraft(typed, { text: 'b' })
    event('mail.outbox', { id: 'o2', mailbox_id: 'b1', state: 'sent' })
    const left = get().mail.drafts
    expect(left.some((d) => d.id === seen)).toBe(false)
    const mine = left.find((d) => d.id === typed)
    expect(mine).toMatchObject({ text: 'b' })
    expect(mine?.planned).toBeUndefined()
  })
})

describe('mail events', () => {
  it('puts a sign-in code in the notification', async () => {
    const code = mail(9, { subject: 'Your sign-in code' })
    event('mail.new', { mailbox_id: 'b1', notify: true, messages: [code] })
    await vi.waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Noor: 482913', chatId: 'mail:code:482913:m9' }),
      ),
    )
  })

  it('notifies in the background, for mailboxes that may', () => {
    event('mail.new', { mailbox_id: 'b1', notify: true, messages: [mail(9)] })
    expect(notify).toHaveBeenCalledWith({ title: 'Noor', body: 'Mail 9', chatId: 'mail:m9' })
    event('mail.new', { mailbox_id: 'b1', notify: false, messages: [mail(9)] })
    focused = true
    const typed = Date.now()
    window.atriumFront = {
      ...{ inside: true, typed, moved: 0, beside: false },
      ...{ pages: new Set(), changed: new Set() },
    }
    event('mail.new', { mailbox_id: 'b1', notify: true, messages: [mail(9)] })
    expect(notify).toHaveBeenCalledOnce()
    event('mail.new', { mailbox_id: 'b1', notify: true, messages: [mail(7), mail(8)] })
    // With what the card needs to show the logo of the mailbox, or of who wrote.
    expect(useNotices.getState().list).toMatchObject([
      { chatId: 'mailbox:b1', box: { id: 'b1' } },
      { title: 'Noor', chatId: 'mail:m9', mail: { id: 'm9' } },
    ])
    delete window.atriumFront
  })

  it('asks for the logos of senders once and together, and takes those that come later', async () => {
    api.logos.mockRejectedValueOnce(new Error('offline'))
    get().askSenderLogo('fails.nl')
    await vi.waitFor(() => expect(api.logos).toHaveBeenCalledOnce())
    await Promise.resolve()
    for (const d of ['em.shop.nl', 'late.nl', 'em.shop.nl', '', 'fails.nl']) get().askSenderLogo(d)
    await vi.waitFor(() => expect(get().mail.logos['shop.nl']?.logo).toBe('data:shop'))
    expect(api.logos).toHaveBeenCalledTimes(2)
    expect(api.logos).toHaveBeenLastCalledWith(['em.shop.nl', 'late.nl', 'fails.nl'])
    event('mail.logo', { site: 'late.nl', logo: 'data:late' })
    expect(Object.keys(get().mail.logos)).toEqual(['shop.nl', 'late.nl'])
  })

  it('asks for the photos of senders once and together, and takes those that come later', async () => {
    for (const e of ['noor@org.nl', 'tim@org.nl', 'noor@org.nl', '']) get().askSenderPhoto(e)
    await vi.waitFor(() => expect(get().mail.photos['noor@org.nl']).toBe('data:noor'))
    expect(api.photos).toHaveBeenCalledOnce()
    expect(api.photos).toHaveBeenCalledWith(['noor@org.nl', 'tim@org.nl'])
    event('mail.photo', { email: 'tim@org.nl', photo: 'data:tim' })
    event('mail.photo', { email: 'noor@org.nl', photo: '' })
    expect(get().mail.photos).toEqual({ 'noor@org.nl': '', 'tim@org.nl': 'data:tim' })
  })

  it('does a job once and gives the answer', async () => {
    const job = { id: 'j1', mailbox_id: 'w1', action: 'send' }
    event('mail.job', job)
    event('mail.job', job)
    await vi.waitFor(() => expect(api.finishJob).toHaveBeenCalled())
    expect(mailWebRun).toHaveBeenCalledOnce()
    expect(api.finishJob).toHaveBeenCalledWith('j1', { data: { messages: [] } })
  })

  it('sends nothing when the core gave up on it already', async () => {
    api.takeJob.mockRejectedValueOnce(new Error('That is not waiting any more'))
    event('mail.job', { id: 'j9', mailbox_id: 'w1', action: 'send' })
    await vi.waitFor(() => expect(api.finishJob).toHaveBeenCalled())
    expect(api.takeJob).toHaveBeenCalledWith('j9')
    expect(mailWebRun).not.toHaveBeenCalled()
    expect(api.finishJob).toHaveBeenCalledWith('j9', { error: 'That is not waiting any more' })
  })

  it('passes on why a job failed, and does no old jobs', async () => {
    mailWebRun.mockRejectedValueOnce(
      new Error("Error invoking remote method 'atrium:mail-web-run': Error: Sign in first"),
    )
    event('mail.job', { id: 'j2', mailbox_id: 'w1', action: 'list' })
    await vi.waitFor(() =>
      expect(api.finishJob).toHaveBeenCalledWith('j2', { error: 'Sign in first' }),
    )
    event('mail.job', { id: 'j3', mailbox_id: 'w1', action: 'send' }, true)
    expect(mailWebRun).toHaveBeenCalledOnce()
    expect(api.finishJob).toHaveBeenLastCalledWith('j3', { error: expect.any(String) })
  })

  it('goes back to all inboxes when the open mailbox is removed', () => {
    get().openMail({ mailbox: 'b1', folder: null })
    event('mail.removed', { id: 'b1' })
    expect(get().mail).toMatchObject({ boxes: [], view: { mailbox: null }, messages: {} })
  })
})

describe('web mailboxes', () => {
  const state = (unread: number | null) => get().mailWebState({ id: 'w1', status: 'ready', unread })

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('passes the count on, and only calls a rise news', () => {
    event('mail.mailbox', box('w1', { kind: 'web', state: 'web', name: 'Work' }))
    state(null)
    expect(api.setUnread).not.toHaveBeenCalled()
    state(57) // everything that was there when signing in
    vi.runAllTimers()
    expect(notify).not.toHaveBeenCalled()
    state(58)
    vi.runAllTimers()
    expect(notify).toHaveBeenCalledWith({
      title: 'Work',
      body: '1 new mail',
      chatId: 'mailbox:w1',
    })
    state(12)
    vi.runAllTimers()
    expect(notify).toHaveBeenCalledOnce()
    expect(api.setUnread.mock.calls).toEqual([
      ['w1', 57],
      ['w1', 58],
      ['w1', 12],
    ])
  })

  it('does not call it news when something is snoozed that the page still counts', () => {
    const work = { kind: 'web', state: 'web', name: 'Work' } as const
    event('mail.mailbox', box('w1', { ...work, unread: 2, page_unread: 2 }))
    event('mail.mailbox', box('w1', { ...work, unread: 1, page_unread: 2 }))
    state(2)
    vi.runAllTimers()
    expect(notify).not.toHaveBeenCalled()
    expect(api.setUnread).not.toHaveBeenCalled()
    state(3)
    vi.runAllTimers()
    expect(notify).toHaveBeenCalledOnce()
    expect(api.setUnread).toHaveBeenLastCalledWith('w1', 3)
    expect(get().mail.boxes.find((b) => b.id === 'w1')).toMatchObject({ unread: 2, page_unread: 3 })
  })

  it('snoozes the conversation, and gets a code without opening the page', async () => {
    vi.useRealTimers()
    event('mail.mailbox', box('w1', { kind: 'web', state: 'web', provider: 'outlook' }))
    await showList(web('a', { subject: 'Your sign-in code', date: Date.now() }))
    await vi.waitFor(() => expect(get().mail.codes['web:w1:a']).toBe('482913'))
    expect(api.insight).toHaveBeenCalledWith('web:w1:a', true)
    expect(api.get).not.toHaveBeenCalled()
    const at = Date.now() + 86_400_000
    await get().snoozeMail(['web:w1:a~0123456789abcdef'], at)
    expect(api.snooze).toHaveBeenLastCalledWith(['web:w1:a'], at)
  })

  const web = (key: string, patch: Partial<MailMessage> = {}): MailMessage =>
    mail(1, { id: `web:w1:${key}`, mailbox_id: 'w1', folder_id: '', web: true, ...patch })

  it('tells who wrote instead of the count, when the page says so', () => {
    event('mail.mailbox', box('w1', { kind: 'web', state: 'web', name: 'Work', unread: 1 }))
    state(2)
    event('mail.new', { mailbox_id: 'w1', notify: true, messages: [web('a')] })
    vi.runAllTimers()
    expect(notify.mock.calls).toEqual([
      [{ title: 'Noor · Work', body: 'Mail 1', chatId: 'mail:web:w1:a' }],
    ])
  })

  const page = (provider: string) =>
    event('mail.mailbox', box('w1', { kind: 'web', state: 'web', provider }))
  /** Shows a list with these in all inboxes. */
  const showList = async (...messages: MailMessage[]) => {
    api.list.mockResolvedValueOnce({ messages, more: false })
    get().openMail({ mailbox: null, folder: null })
    await vi.waitFor(() =>
      expect(get().mail.lists[get().mail.showing]?.ids.length).toBe(messages.length),
    )
  }
  const opened = () => api.get.mock.calls.map(([id]) => id)

  it.each(['outlook', 'outlook-live', 'owa'])(
    'opens %s in the list and keeps its place across a visit to the page',
    async (provider) => {
      page(provider)
      const inbox = { mailbox: 'w1', folder: null }
      get().openMail(inbox)
      expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ mailbox: 'w1' }))
      expect(api.refresh).toHaveBeenCalledWith(expect.objectContaining({ mailbox: 'w1', check: 1 }))
      expect(api.folders).toHaveBeenCalledWith('w1')
      const place = { mailbox: 'w1', folder: 'Inbox > Ann' }
      get().openMail(place)
      get().setMailFilter('files')
      expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ ...place, files: 1 }))
      get().setMailSearch('report')
      const { showing, view } = get().mail
      get().openMailboxPage('w1')
      expect(get().mail.view).toMatchObject({ ...view, inPage: true })
      expect(get().mail.showing).toBe(showing)
      get().backToMailList()
      expect(get().mail.view).toMatchObject({ ...view, inPage: false })
      expect(api.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ mailbox: 'w1', folder: undefined, files: 1, q: 'report' }),
      )
      await vi.waitFor(() => expect(get().mail.reading).toBeNull())
    },
  )

  it('can sign in before there is mail, and retries a failed inbox check without losing the list', async () => {
    page('outlook')
    api.list.mockClear()
    get().openMailboxPage('w1')
    expect(get().mail.view).toMatchObject({ mailbox: 'w1', inPage: true })
    expect(api.list).not.toHaveBeenCalled()
    api.refresh.mockRejectedValueOnce(new Error('Outlook did not answer'))
    get().backToMailList()
    await vi.waitFor(() => expect(get().mail.reading).toBeNull())
    expect(get().mail.refreshProblem?.message).toBe('Outlook did not answer')
    expect(shown()).toHaveLength(3)
    await get().loadMailList()
    expect(get().mail.refreshProblem).toBeNull()
    expect(api.refresh).toHaveBeenCalledTimes(2)
    await get().loadMoreMail()
    expect(api.older).not.toHaveBeenCalled()
  })

  it('takes over a changed Outlook folder and attachment flag on the same conversation', () => {
    page('outlook')
    get().adoptMail([web('a', { folder: 'Archive' })])
    get().adoptMail([web('a', { folder: 'Customers', has_files: true })])
    expect(get().mail.messages['web:w1:a']).toMatchObject({ folder: 'Customers', has_files: true })
  })

  it('ignores a late failure after leaving and reopening an Outlook folder', async () => {
    page('outlook')
    const inbox = { mailbox: 'w1', folder: null }
    let fail = (): void => undefined
    let done = (): void => undefined
    const first = new Promise<undefined>((_, reject) => {
      fail = () => reject(new Error('Outlook did not answer'))
    })
    const last = new Promise<undefined>((resolve) => {
      done = () => resolve(undefined)
    })
    api.refresh
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(last)
    get().openMail(inbox)
    get().openMail({ mailbox: 'w1', folder: 'Archive' })
    get().openMail(inbox)
    fail()
    await first.catch(() => undefined)
    expect(get().mail.refreshProblem).toBeNull()
    expect(get().mail.reading).toBe(get().mail.showing)
    done()
    await vi.waitFor(() => expect(get().mail.reading).toBeNull())
  })

  it('offers another attempt when Outlook fails to list its folders', async () => {
    page('outlook')
    api.folders.mockRejectedValueOnce(new Error('Sign in first'))
    await get().loadMailFolders('w1')
    expect(get().mail.folderProblems.w1).toBe('Sign in first')
    await get().loadMailFolders('w1')
    expect(get().mail.folderProblems.w1).toBeUndefined()
    expect(get().mail.folders.w1).toEqual(folders)
  })

  it('opens a message here, and marks it as read', async () => {
    vi.useRealTimers()
    page('outlook')
    server = [web('a:b')]
    get().adoptMail(server)
    get().openMessageMail('web:w1:a:b')
    expect(get().mail.openId).toBe('web:w1:a:b')
    await vi.waitFor(() => expect(get().mail.bodies['web:w1:a:b']?.text).toBe('Hi'))
    expect(get().mail.messages['web:w1:a:b']?.unread).toBe(false)
    expect(mailWebOpen).not.toHaveBeenCalled()
  })

  it('opens a message of Gmail in its own page', () => {
    page('gmail-web')
    get().openMailPage('today')
    get().openMessageMail('web:w1:a:b')
    expect(mailWebOpen).toHaveBeenCalledWith('w1', 'a:b')
    expect(get().mail).toMatchObject({ page: null, openId: null, view: { mailbox: 'w1' } })
    expect(api.get).not.toHaveBeenCalled()
  })

  it('opens the page of any of them when asked, with an answer or without', () => {
    page('outlook')
    get().adoptMail([web('a', { folder: 'Clients > Ann' })])
    get().openInPage('web:w1:a')
    expect(mailWebOpen).toHaveBeenLastCalledWith('w1', 'a', 'Clients > Ann', 'Mail 1')
    // An older mail of the conversation is in the same place.
    get().openInPage('web:w1:a~0123456789abcdef', 'replyAll')
    expect(mailWebOpen).toHaveBeenLastCalledWith('w1', 'a', 'Clients > Ann', 'Mail 1', 'replyAll')
    expect(get().mail).toMatchObject({ openId: null, view: { mailbox: 'w1' } })
  })

  it('closes the chat for a message from the inbox', () => {
    page('outlook')
    get().adoptMail([web('a')])
    get().setView('inbox')
    get().openInboxMail('web:w1:a')
    expect(get()).toMatchObject({ activeKey: null, mail: { beside: true, openId: 'web:w1:a' } })
    expect(mailBeside(get())).toBe(true)
  })

  it('never loads a message ahead', async () => {
    page('outlook')
    expect(await get().loadMailBody('web:w1:a')).toBeNull()
    expect(api.peek).not.toHaveBeenCalled()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('reads a conversation again when something new came in it', async () => {
    vi.useRealTimers()
    page('outlook')
    server = [web('a', { date: 100 })]
    get().adoptMail(server)
    await get().loadMailBody('web:w1:a', true)
    await get().loadMailBody('web:w1:a', true)
    expect(opened()).toEqual(['web:w1:a'])
    server = [web('a', { date: 200 })]
    get().adoptMail(server)
    await get().loadMailBody('web:w1:a', true)
    await get().loadMailBody('web:w1:a', true)
    expect(opened()).toEqual(['web:w1:a', 'web:w1:a'])
    expect(get().mail.bodies['web:w1:a']?.date).toBe(200)
  })

  it('opens only the one where the keys rest', async () => {
    vi.useRealTimers()
    page('outlook')
    server = [mail(1), web('a', { date: 9998 }), web('b', { date: 9997 })]
    await showList(...server)
    get().openMessageMail('m1')
    get().moveMailCursor(1)
    expect(get().mail.openId).toBe('web:w1:a')
    get().moveMailCursor(1)
    expect(get().mail.openId).toBe('web:w1:b')
    await vi.waitFor(() => expect(opened()).toEqual(['m1', 'web:w1:b']))
  })

  it('opens after the mail before it is archived, and goes with its conversation', async () => {
    vi.useRealTimers()
    page('outlook')
    server = [mail(1), web('a', { date: 9998 }), mail(3)]
    await showList(...server)
    get().openMessageMail('m1')
    void get().moveMail(['m1'], { role: 'archive' })
    expect(get().mail.openId).toBe('web:w1:a')
    const older = 'web:w1:a~0123456789abcdef'
    get().adoptMail([web('a~0123456789abcdef', { unread: false })])
    server.push(web('a~0123456789abcdef', { unread: false }))
    get().openMessageMail(older)
    api.move.mockClear()
    await get().moveMail([older], { role: 'archive' })
    expect(api.move.mock.calls).toEqual([[['web:w1:a'], { role: 'archive' }]])
    expect(get().mail.openId).toBe('m3')
  })

  it('in Gmail is never opened by going through the list or by other mail', async () => {
    vi.useRealTimers()
    page('gmail-web')
    server = [mail(1), mail(3)]
    await showList(mail(1), web('a', { date: 9998 }), mail(3))
    get().openMessageMail('m1')
    get().moveMailCursor(1)
    expect(get().mail).toMatchObject({ openId: 'm1', cursorId: 'web:w1:a' })
    get().moveMailCursor(-1)
    void get().moveMail(['m1'], { role: 'archive' })
    expect(get().mail).toMatchObject({ openId: null, cursorId: 'web:w1:a' })
    expect(mailWebOpen).not.toHaveBeenCalled()
  })

  it('archives together with other mail, and leaves alone what only the page can do', async () => {
    vi.useRealTimers()
    get().adoptMail([web('a'), web('b')])
    await get().markMail(['web:w1:a', 'm1'], { starred: true })
    expect(api.mark).toHaveBeenLastCalledWith(['m1'], { starred: true })
    expect(get().mail.messages['web:w1:a']?.starred).toBe(false)
    api.move.mockClear()
    await get().moveMail(['web:w1:a'], { role: 'junk' })
    expect(api.move).not.toHaveBeenCalled()
    await get().moveMail(['web:w1:a', 'm1'], { role: 'archive' })
    expect(api.move.mock.calls.map(([ids]) => ids)).toEqual([['m1'], ['web:w1:a']])
    expect(get().toast?.undo).toBeUndefined()
  })

  it('moves mail to a folder of the page', async () => {
    vi.useRealTimers()
    page('outlook')
    get().adoptMail([web('a'), web('b', { folder: 'Clients > Ann' })])
    api.move.mockClear()
    const ann = {
      id: 'Clients > Ann',
      mailbox_id: 'w1',
      name: 'Clients / Ann',
      total: 1,
      unread: 0,
    }
    await get().moveMail(['web:w1:a'], { folder: { ...ann, mailbox_id: 'w2' } })
    expect(api.move).not.toHaveBeenCalled()
    await get().moveMail(['web:w1:a', 'web:w1:b'], { folder: ann })
    expect(api.move).toHaveBeenCalledWith(['web:w1:a'], { folder_id: 'Clients > Ann' })
    await get().moveMail(['web:w1:b'], { folder: { ...ann, id: 'Inbox', role: 'inbox' } })
    expect(api.move).toHaveBeenLastCalledWith(['web:w1:b'], { role: 'inbox' })
  })

  it('flags mail of Outlook, and puts back what left its inbox', async () => {
    vi.useRealTimers()
    page('outlook')
    get().adoptMail([web('a'), web('b', { folder: 'Clients > Ann' })])
    await get().markMail(['web:w1:a'], { starred: true })
    expect(api.mark).toHaveBeenLastCalledWith(['web:w1:a'], { starred: true })
    expect(get().mail.messages['web:w1:a']?.starred).toBe(true)
    api.move.mockClear()
    await get().moveMail(['web:w1:a', 'web:w1:b'], { role: 'junk' })
    get().toast?.undo?.()
    await vi.waitFor(() =>
      expect(api.move.mock.calls).toEqual([
        [['web:w1:a', 'web:w1:b'], { role: 'junk' }],
        [['web:w1:a'], { role: 'inbox' }],
        [['web:w1:b'], { folder_id: 'Clients > Ann' }],
      ]),
    )
  })

  it('cannot do that in Gmail', async () => {
    vi.useRealTimers()
    page('gmail-web')
    get().adoptMail([web('a')])
    api.mark.mockClear()
    api.move.mockClear()
    await get().markMail(['web:w1:a'], { starred: true })
    await get().moveMail(['web:w1:a'], { role: 'junk' })
    expect(api.mark).not.toHaveBeenCalled()
    expect(api.move).not.toHaveBeenCalled()
    await get().moveMail(['web:w1:a'], { role: 'archive' })
    expect(get().toast?.undo).toBeUndefined()
  })

  it('gets the pictures of an open mail once they are asked for', async () => {
    vi.useRealTimers()
    page('outlook')
    server = [web('a')]
    get().adoptMail(server)
    await get().loadMailBody('web:w1:a', true)
    await get().loadMailPictures('web:w1:a')
    expect(api.pictures).not.toHaveBeenCalled() // nothing is hidden
    const body = get().mail.bodies['web:w1:a']!
    const hidden = { ...body, hidden_pictures: true }
    const show = () =>
      useStore.setState((s) => ({ mail: { ...s.mail, bodies: { 'web:w1:a': hidden } } }))
    show()
    api.pictures.mockRejectedValueOnce(new Error('No'))
    await get().loadMailPictures('web:w1:a')
    expect(get().mail.bodies['web:w1:a']).toBe(hidden)
    api.pictures.mockResolvedValueOnce(body)
    await get().loadMailPictures('web:w1:a')
    expect(get().mail.bodies['web:w1:a']).toBe(body)
  })
})

describe('writing', () => {
  it('drops a draft in which nothing was written and keeps the others', () => {
    const id = get().startMail({ subject: 'Re: Hi' })
    get().closeComposer()
    expect(get().mail.drafts).toEqual([])
    const kept = get().startMail({})
    get().patchDraft(kept ?? '', { text: 'Dear' })
    get().closeComposer()
    expect(get().mail).toMatchObject({ composing: null, drafts: [{ id: kept, text: 'Dear' }] })
    expect(id).not.toBe(kept)
  })

  it('puts the signature above the old mail, and that alone is nothing written', async () => {
    api.signature.mockResolvedValueOnce({ text: 'Alex' })
    const quote = '\n\nOn Monday, Noor wrote:\n> Hi\n'
    const id = get().startMail({ text: quote })
    await vi.waitFor(() => expect(get().mail.drafts[0]?.text).toBe(`\n\nAlex${quote}`))
    get().closeComposer()
    expect(get().mail.drafts).toEqual([])
    get().startMail({ text: 'old', replaces: 'm1' })
    expect(get().mail.drafts[0]?.text).toBe('old')
    expect(id).not.toBeNull()
  })

  it('says why there is nothing to write from', () => {
    event('mail.removed', { id: 'b1' })
    expect(get().startMail({})).toBeNull()
    expect(get().toast?.action?.label).toBe('Add mailbox')
  })
})

describe('mail between the chats', () => {
  const rows = () => inboxKeys(get(), Date.now())
  const chat = (id: string, at: number): Chat => ({
    id,
    account_id: 'a1',
    network: 'whatsapp',
    kind: 'group',
    title: id,
    unread_count: 0,
    mentions: 0,
    mentions_only: false,
    request: false,
    blocked: false,
    disappearing: 0,
    muted_until: null,
    pinned: false,
    archived: false,
    low_priority: false,
    snoozed_until: null,
    last_activity_at: at,
    labels: [],
    capabilities: {} as Chat['capabilities'],
  })

  beforeEach(async () => {
    useStore.setState({ view: 'inbox', chats: { g: chat('g', 9_998.5) } })
    get().setPref('mailInInbox', true)
    await get().loadInboxMail()
  })

  it('is off until somebody turns it on', () => {
    get().setPref('mailInInbox', false)
    expect(rows()).toEqual(['chat:g'])
  })

  it('shows both by date, and only chats with a network or another tab open', () => {
    expect(rows()).toEqual(['mail:m1', 'chat:g', 'mail:m2', 'mail:m3'])
    useStore.setState({ networkFilter: 'whatsapp' })
    expect(rows()).toEqual(['chat:g'])
    useStore.setState({ networkFilter: null, tab: 'groups' })
    expect(rows()).toEqual(['chat:g'])
  })

  it('opens a mail beside the list, and closes the chat for it', () => {
    useStore.setState({ activeKey: 'chat:g' })
    get().setCursor('mail:m2')
    get().openCursor()
    expect(get()).toMatchObject({ view: 'inbox', activeKey: null, cursorKey: 'mail:m2' })
    expect(mailBeside(get())).toBe(true)
    expect(get().closeInboxMail()).toBe(true)
    expect(mailBeside(get())).toBe(false)
    expect(get().closeInboxMail()).toBe(false)
  })

  it('leaves no row marked after closing a chat, and the arrows go on from it', () => {
    get().openConversation('chat:g')
    expect(get().closeConversation()).toBe(true)
    expect(get().cursorKey).toBeNull()
    get().moveCursor(1)
    expect(get().cursorKey).toBe('mail:m2')
  })

  it('writes the answer beside the list too', () => {
    get().openInboxMail('m1')
    get().startMail({ replyTo: 'm1' })
    expect(get().view).toBe('inbox')
    expect(get().closeInboxMail()).toBe(true)
    expect(get().mail).toMatchObject({ composing: null, openId: 'm1' })
  })

  it('goes on with the next row after archiving', async () => {
    get().openInboxMail('m2')
    await get().moveMail(['m2'], { role: 'archive' })
    expect(rows()).toEqual(['mail:m1', 'chat:g', 'mail:m3'])
    expect(get().mail.openId).toBe('m3')
    expect(get().cursorKey).toBe('mail:m3')
  })

  it('does not take the open mail to the mail screen', () => {
    get().openInboxMail('m1')
    get().openMail()
    expect(get().mail).toMatchObject({ beside: false, openId: null })
  })

  it('hears of new mail while the mail screen shows a folder', async () => {
    get().openMail({ mailbox: 'b1', folder: 'f-archive' })
    get().setView('inbox')
    server = [mail(0), ...server]
    event('mail.changed', { mailbox_id: 'b1' })
    await vi.waitFor(() => expect(rows()[0]).toBe('mail:m0'))
  })

  it('keeps a mail that was read under Unread while it is open', async () => {
    useStore.setState({ tab: 'unread' })
    await get().loadInboxMail()
    get().openInboxMail('m1')
    await vi.waitFor(() => expect(get().mail.messages.m1?.unread).toBe(false))
    await get().loadInboxMail()
    expect(rows()).toContain('mail:m1')
    get().closeInboxMail()
    await get().loadInboxMail()
    expect(rows()).toEqual(['mail:m2', 'mail:m3'])
  })

  it('reads more only from this computer', async () => {
    server = Array.from({ length: 70 }, (_, i) => mail(i))
    useStore.setState(initial, true)
    useStore.setState({ view: 'inbox', chats: { g: chat('g', 1) } })
    get().setPref('mailInInbox', true)
    await get().loadMail()
    // The chat is older than the last mail that was read, and waits for the rest.
    await vi.waitFor(() => expect(rows()).toHaveLength(50))
    await get().loadMoreInboxMail()
    expect(rows()).toHaveLength(71)
    expect(rows().at(-1)).toBe('chat:g')
    await get().loadMoreInboxMail()
    expect(api.older).not.toHaveBeenCalled()
  })
})
