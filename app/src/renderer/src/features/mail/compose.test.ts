import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import type { AtriumClient } from '@/api/http'
import type { Mailbox, MailBody, OutgoingMail, PlannedMail, PlannedPatch } from '@/api/mail'
import { setClient } from '@/api/session'

vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', globalThis)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })
const { useStore } = await import('@/store')
const { answerMail, changePlanned, keepPrepared, planMail, savePlanned, sendMail, takeBack } =
  await import('./compose')

const get = () => useStore.getState()
const planned = (patch: Partial<PlannedMail> = {}): PlannedMail => ({
  id: 'o1',
  mailbox_id: 'b1',
  state: 'waiting',
  send_at: Date.now() + 3_600_000,
  created_at: 0,
  mail: {
    mailbox_id: 'b1',
    to: [{ email: 'noor@example.com' }],
    cc: [],
    bcc: [],
    subject: 'Offer',
    text: 'Hi',
    reply_to_id: 'm1',
  },
  files: [
    { name: 'a.pdf', type: 'application/pdf', size: 1 },
    { name: 'b.pdf', type: 'application/pdf', size: 2 },
  ],
  rev: 4,
  ...patch,
})
const api = {
  signature: vi.fn(async () => ({ text: '' })),
  overview: vi.fn(async () => Promise.reject(new Error('no'))),
  list: vi.fn(async () => ({ messages: [], more: false })),
  refresh: vi.fn(async () => undefined),
  plan: vi.fn(async (_mail: OutgoingMail, at: number) => planned({ send_at: at })),
  cancelPlanned: vi.fn(async () => undefined),
  changePlanned: vi.fn(async (_id: string, _patch: PlannedPatch) => planned({ rev: 5 })),
  sendPlanned: vi.fn(async () => undefined),
  planned: vi.fn(async () => planned()),
  move: vi.fn(async () => undefined),
  send: vi.fn(async (_mail: OutgoingMail) => undefined),
  get: vi.fn(async (id: string): Promise<MailBody> => Promise.reject(new Error(id))),
}
const box = { id: 'b1', kind: 'imap', name: 'Work', email: 'me@example.com' } as Mailbox
const initial = get()

beforeEach(() => {
  vi.clearAllMocks()
  setClient({ mail: api } as unknown as AtriumClient)
  useStore.setState(initial, true)
  useStore.setState((s) => ({ mail: { ...s.mail, loaded: true, boxes: [box], drafts: [] } }))
})

it('plans a mail, and Undo gives the draft back', async () => {
  const at = Date.now() + 7_200_000
  const id = get().startMail({ to: [{ email: 'noor@example.com' }], text: 'Hi', remindDays: 3 })
  await planMail(id ?? '', at)
  expect(api.plan).toHaveBeenCalledWith(
    expect.objectContaining({ mailbox_id: 'b1', text: 'Hi', remind_days: 3 }),
    at,
  )
  expect(get().mail.drafts).toEqual([])
  get().toast?.undo?.()
  await vi.waitFor(() => expect(get().mail).toMatchObject({ composing: id, drafts: [{ id }] }))
  expect(api.cancelPlanned).toHaveBeenCalledWith('o1', false)
})

it('sends the formatting of a mail that comes from the outbox', async () => {
  const mail = { ...planned().mail, html: '<b>Hi</b>' }
  api.planned.mockResolvedValueOnce(planned({ mail }))
  await changePlanned(planned())
  const draft = get().mail.drafts[0]
  expect(draft).toMatchObject({ html: '<b>Hi</b>' })
  await savePlanned(draft?.id ?? '')
  expect(api.changePlanned.mock.calls[0]?.[1].mail?.html).toMatch(
    /^<div id="atrium-mail"[^>]+><b>Hi/,
  )
})

it('says which draft it goes on with, so that an answer stays an answer', async () => {
  const id = get().startMail({ to: [{ email: 'noor@example.com' }], text: 'Hi', replaces: 'm7' })
  await planMail(id ?? '', Date.now() + 7_200_000)
  expect(api.plan.mock.calls[0]?.[0]).toMatchObject({ draft_id: 'm7', reply_to_id: undefined })
})

it('keeps the draft when the core refuses the time', async () => {
  api.plan.mockRejectedValueOnce(new Error('Choose a moment within two years'))
  const id = get().startMail({ text: 'Hi' })
  await expect(planMail(id ?? '', 1)).rejects.toThrow('two years')
  expect(get().mail.drafts).toHaveLength(1)
})

it('changes a planned mail for the version that was on screen, with the files that stay', async () => {
  await changePlanned(planned())
  const draft = get().mail.drafts[0]
  expect(draft).toMatchObject({ subject: 'Offer', text: 'Hi', replyTo: 'm1' })
  if (!draft?.planned) throw new Error('no draft')
  get().patchDraft(draft.id, { text: 'Hello', planned: { ...draft.planned, keep: [1] } })
  api.sendPlanned.mockRejectedValueOnce(new Error('Not connected'))
  await expect(savePlanned(draft.id, 'now')).rejects.toThrow('Not connected')
  expect(api.changePlanned).toHaveBeenCalledWith(
    'o1',
    expect.objectContaining({ keep_files: [1], rev: 4, send_at: undefined }),
  )
  // It was saved, so the next try is about the new version.
  expect(get().mail.drafts[0]?.planned?.rev).toBe(5)
  await savePlanned(draft.id, 'now')
  expect(get().mail.drafts).toEqual([])
  expect(get().toast?.text).toBe('Sent')
})

describe('a mail that an agent prepared', () => {
  const review = (patch: Partial<PlannedMail> = {}): PlannedMail =>
    planned({ state: 'review', send_at: 0, files: [], ...patch })
  const open = async (): Promise<string> => {
    api.planned.mockResolvedValueOnce(review())
    await changePlanned(review())
    return get().mail.drafts[0]?.id ?? ''
  }

  it('saves what somebody changed when they leave it, and nothing when they only looked', async () => {
    const id = await open()
    await keepPrepared(id)
    expect(api.changePlanned).not.toHaveBeenCalled()
    get().patchDraft(id, { text: 'Hello' })
    api.changePlanned.mockResolvedValueOnce(review({ rev: 5 }))
    get().closeComposer()
    await keepPrepared(id)
    expect(api.changePlanned).toHaveBeenCalledWith(
      'o1',
      expect.objectContaining({ rev: 4, send_at: undefined }),
    )
    expect(get().mail.drafts).toEqual([])
  })

  it('sends the version that was on the screen', async () => {
    const id = await open()
    api.changePlanned.mockResolvedValueOnce(review({ rev: 5 }))
    await savePlanned(id, 'now')
    expect(api.sendPlanned).toHaveBeenCalledWith('o1', 5)
  })

  it('keeps what somebody typed when the agent changed it too', async () => {
    const id = await open()
    get().patchDraft(id, { text: 'Mine' })
    api.changePlanned.mockRejectedValueOnce(new Error('This mail was changed in the meantime'))
    api.planned.mockResolvedValueOnce(review({ rev: 6 }))
    await expect(savePlanned(id)).rejects.toThrow('Your AI agent changed this mail')
    expect(get().mail.drafts[0]).toMatchObject({ text: 'Mine', planned: { rev: 6 } })
    // Opened again from the outbox after another change.
    api.planned.mockResolvedValueOnce(review({ rev: 7 }))
    await changePlanned(review({ rev: 7 }))
    expect(get().mail.drafts).toMatchObject([{ id, text: 'Mine', planned: { rev: 7 } }])
    api.changePlanned.mockResolvedValueOnce(review({ rev: 8 }))
    await savePlanned(id)
    expect(get().toast?.text).toBe('Saved')
  })
})

it('answers mail of Gmail on the web in its page', async () => {
  const mailWebOpen = vi.fn()
  vi.stubGlobal('atrium', { mailWebOpen })
  const web = { ...box, id: 'w1', kind: 'web', provider: 'gmail-web' } as Mailbox
  useStore.setState((s) => ({ mail: { ...s.mail, boxes: [box, web] } }))
  await answerMail('web:w1:a', 'forward')
  expect(mailWebOpen).toHaveBeenCalledWith('w1', 'a', undefined, undefined, 'forward')
  expect(get().mail.drafts).toEqual([])
  vi.stubGlobal('atrium', undefined)
})

it('writes and answers from Outlook on the web in Atrium itself', async () => {
  const mailWebOpen = vi.fn()
  vi.stubGlobal('atrium', { mailWebOpen })
  const web = { ...box, id: 'w1', kind: 'web', provider: 'outlook' } as Mailbox
  useStore.setState((s) => ({ mail: { ...s.mail, boxes: [box, web] } }))
  api.get.mockResolvedValueOnce({
    id: 'web:w1:a',
    mailbox_id: 'w1',
    subject: 'Offer',
    from: { name: 'Noor', email: 'noor@example.com' },
    to: [{ email: 'me@example.com' }],
    date: 1,
    web: true,
  } as MailBody)
  await answerMail('web:w1:a~0123456789abcdef', 'reply')
  expect(mailWebOpen).not.toHaveBeenCalled()
  expect(get().mail.drafts).toMatchObject([
    {
      mailboxId: 'w1',
      to: [{ email: 'noor@example.com' }],
      subject: 'Re: Offer',
      replyTo: 'web:w1:a',
      text: '',
    },
  ])
  get().startMail({ mailboxId: 'w1', subject: 'New' })
  expect(get().mail.drafts.at(-1)).toMatchObject({ mailboxId: 'w1', subject: 'New' })
  vi.stubGlobal('atrium', undefined)
})

it('sends the signature that is in the editor from Outlook on the web', async () => {
  const web = { ...box, id: 'w1', kind: 'web', provider: 'outlook' } as Mailbox
  useStore.setState((s) => ({ mail: { ...s.mail, boxes: [web] } }))
  get().setPref('undoSend', 0)
  const known = { text: 'Alex', formatted: true, html: '<b>Alex</b>' }
  const write = async (): Promise<OutgoingMail | undefined> => {
    const id = get().startMail({ to: [{ email: 'noor@example.com' }], text: 'Hi' }) ?? ''
    await vi.waitFor(() => expect(get().mail.drafts[0]?.signature).toBeDefined())
    sendMail(id)
    await vi.waitFor(() => expect(get().mail.drafts).toEqual([]))
    return api.send.mock.calls.at(-1)?.[0]
  }
  // An older core lets the page put its own there.
  api.signature.mockResolvedValueOnce(known)
  expect(await write()).toMatchObject({ text: 'Hi' })
  expect(api.send.mock.calls[0]?.[0]).not.toHaveProperty('signed')
  get().tookSignature('w1', { ...known, signs: true })
  const sent = await write()
  expect(sent).toMatchObject({ signed: true, text: 'Hi\n\nAlex' })
  expect(sent?.html).toContain('<div id="Signature"><b>Alex</b></div>')
})

describe('sending', () => {
  const write = (): string => get().startMail({ to: [{ email: 'noor@example.com' }], text: 'Hi' })!
  const draft = () => get().mail.drafts[0]

  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
  afterEach(() => vi.useRealTimers())

  it('waits for Undo, and then sends it once', async () => {
    get().setPref('undoSend', 10)
    const id = write()
    sendMail(id)
    expect(get().mail).toMatchObject({ composing: null, drafts: [{ id, state: 'held' }] })
    await vi.advanceTimersByTimeAsync(9_900)
    expect(api.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(api.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: [{ email: 'noor@example.com' }], text: 'Hi' }),
    )
    expect(get().mail.drafts).toEqual([])
    takeBack(id)
    expect(get().toast?.text).toBe('This mail has already gone out')
  })

  it('sends nothing after Undo, and opens the mail again', async () => {
    get().setPref('undoSend', 10)
    const id = write()
    sendMail(id)
    get().toast?.undo?.()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.send).not.toHaveBeenCalled()
    expect(get().mail).toMatchObject({ composing: id, drafts: [{ id, state: 'writing' }] })
  })

  it('keeps a mail that was not sent, and says when it may have gone out all the same', async () => {
    get().setPref('undoSend', 0)
    const id = write()
    api.send.mockRejectedValueOnce(new ApiError(502, 'refused', 'The address is wrong'))
    sendMail(id)
    await vi.waitFor(() => expect(draft()?.state).toBe('writing'))
    expect(draft()?.problem).toBe('The address is wrong')
    for (const lost of [new ApiError(502, 'maybe_sent', 'x'), new TypeError('Failed to fetch')]) {
      api.send.mockRejectedValueOnce(lost)
      sendMail(id)
      await vi.waitFor(() => expect(draft()?.state).toBe('writing'))
      expect(draft()?.problem).toMatch(/^This mail may have been sent already/)
    }
    expect(draft()).toMatchObject({ id, text: 'Hi' })
  })

  it('throws the old draft on the server away only after sending', async () => {
    get().setPref('undoSend', 0)
    const id = get().startMail({ to: [{ email: 'noor@example.com' }], text: 'Hi', replaces: 'd1' })!
    api.send.mockRejectedValueOnce(new ApiError(502, 'refused', 'No'))
    sendMail(id)
    await vi.waitFor(() => expect(draft()?.state).toBe('writing'))
    expect(api.move).not.toHaveBeenCalled()
    sendMail(id)
    await vi.waitFor(() => expect(get().mail.drafts).toEqual([]))
    expect(api.move).toHaveBeenCalledExactlyOnceWith(['d1'], { role: 'trash' })
  })
})
