import { beforeEach, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/http'
import type { Mailbox, OutgoingMail, PlannedMail, PlannedPatch } from '@/api/mail'
import { setClient } from '@/api/session'

vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', globalThis)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })
const { useStore } = await import('@/store')
const { answerMail, changePlanned, planMail, savePlanned } = await import('./compose')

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

it('keeps the draft when the core refuses the time', async () => {
  api.plan.mockRejectedValueOnce(new Error('Choose a moment within two years'))
  const id = get().startMail({ text: 'Hi' })
  await expect(planMail(id ?? '', 1)).rejects.toThrow('two years')
  expect(get().mail.drafts).toHaveLength(1)
})

it('changes a planned mail for the version that was on screen, with the files that stay', async () => {
  changePlanned(planned())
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

it('answers mail of a web mailbox in its page', async () => {
  const mailWebOpen = vi.fn()
  vi.stubGlobal('atrium', { mailWebOpen })
  const web = { ...box, id: 'w1', kind: 'web', provider: 'outlook' } as Mailbox
  useStore.setState((s) => ({ mail: { ...s.mail, boxes: [box, web] } }))
  await answerMail('web:w1:a', 'forward')
  expect(mailWebOpen).toHaveBeenCalledWith('w1', 'a', undefined, undefined, 'forward')
  expect(get().mail.drafts).toEqual([])
  vi.stubGlobal('atrium', undefined)
})
