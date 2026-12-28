import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  draftText,
  isUntouched,
  leaveMailDrafts,
  loadMailDrafts,
  saveMailDrafts,
  takeMailDrafts,
  type MailDraft,
} from './mailDrafts'

const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => stored.set(k, v),
})

const draft = (patch: Partial<MailDraft> = {}): MailDraft => {
  const d: MailDraft = {
    id: 'd1',
    mailboxId: 'b1',
    to: [],
    cc: [],
    bcc: [],
    subject: '',
    text: 'Hi',
    files: [],
    state: 'writing',
    start: '',
    at: 1,
    ...patch,
  }
  return { ...d, start: draftText(d) }
}

beforeEach(() => {
  stored.clear()
  loadMailDrafts()
})

const KEY = 'atrium.mail.drafts'
const kept = (): MailDraft[] => JSON.parse(stored.get(KEY) ?? '[]') as MailDraft[]
/** What another page of Atrium writes. */
const elsewhere = (drafts: MailDraft[]): void => void stored.set(KEY, JSON.stringify(drafts))

describe('mail drafts', () => {
  it('come back as they were', () => {
    saveMailDrafts([draft({ subject: 'Offer', to: [{ email: 'a@x.nl' }] })], true)
    expect(loadMailDrafts()[0]).toMatchObject({ subject: 'Offer', to: [{ email: 'a@x.nl' }] })
  })
  it('never go out by themselves after a restart, and say what happened', () => {
    saveMailDrafts(
      [draft({ state: 'sending' }), draft({ id: 'd2', state: 'held', sendAt: 5 })],
      true,
    )
    const [sending, held] = loadMailDrafts()
    expect(sending).toMatchObject({
      state: 'writing',
      problem: expect.stringContaining('sent mail'),
    })
    expect(held).toMatchObject({ state: 'writing', problem: expect.stringContaining('Not sent') })
    expect(held?.sendAt).toBeUndefined()
  })
  it('ignores damaged storage', () => {
    stored.set('atrium.mail.drafts', '{"a":1}')
    expect(loadMailDrafts()).toEqual([])
    stored.set('atrium.mail.drafts', '[{"id":"x"},null]')
    expect(loadMailDrafts()).toEqual([])
  })
  it('knows whether something was written', () => {
    expect(isUntouched(draft())).toBe(true)
    expect(isUntouched({ ...draft(), text: 'Hi there' })).toBe(false)
  })
})

describe('mail drafts of several pages', () => {
  it('does not write over what another page wrote', () => {
    saveMailDrafts([draft()], true)
    elsewhere([...kept(), draft({ id: 'theirs' })])
    saveMailDrafts([draft({ text: 'Mine', at: 2 })], true)
    expect(kept().map((d) => [d.id, d.text])).toEqual([
      ['d1', 'Mine'],
      ['theirs', 'Hi'],
    ])
  })
  it('throws away only what it knew', () => {
    saveMailDrafts([draft(), draft({ id: 'd2' })], true)
    elsewhere([...kept(), draft({ id: 'theirs' })])
    saveMailDrafts([draft()], true)
    expect(kept().map((d) => d.id)).toEqual(['d1', 'theirs'])
  })
  it('takes over a change, a new one and one that is gone', () => {
    const own = [draft(), draft({ id: 'gone' })]
    saveMailDrafts(own, true)
    elsewhere([draft({ text: 'Changed', at: 5 }), draft({ id: 'new' })])
    const next = takeMailDrafts(own, null) ?? []
    expect(next.map((d) => [d.id, d.text])).toEqual([
      ['d1', 'Changed'],
      ['new', 'Hi'],
    ])
    expect(takeMailDrafts(next, null)).toBeNull()
  })
  it('keeps what was written here, and the one that is open', () => {
    saveMailDrafts([draft(), draft({ id: 'open' })], true)
    const own = [draft({ text: 'Mine', at: 9 }), draft({ id: 'open' })]
    elsewhere([draft({ text: 'Theirs' }), draft({ id: 'open', text: 'Theirs' })])
    expect(takeMailDrafts(own, 'open')).toBeNull()
  })
  it('leaves a mail that another page sends to that page', () => {
    const own = [draft()]
    saveMailDrafts(own, true)
    elsewhere([draft({ state: 'held', sendAt: 5 })])
    expect(loadMailDrafts(true)).toEqual([])
    loadMailDrafts()
    saveMailDrafts(own, true)
    elsewhere([draft({ state: 'held', sendAt: 5 })])
    const next = takeMailDrafts(own, 'd1') ?? own
    expect(next).toEqual([])
    saveMailDrafts(next, true)
    expect(kept()[0]?.state).toBe('held')
  })
  it('gives back what it did not send when it goes away', () => {
    leaveMailDrafts([draft({ state: 'held', sendAt: 5 })])
    expect(kept()[0]).toMatchObject({
      state: 'writing',
      problem: expect.stringContaining('Not sent'),
    })
  })
})
