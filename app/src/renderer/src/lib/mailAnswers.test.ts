import { describe, expect, it } from 'vitest'
import type { MailMessage } from '@/api/mail'
import {
  firstGap,
  gapParts,
  isReadyAnswer,
  mayWantAnswer,
  NO_ANSWER,
  readAnswer,
  withoutTags,
} from './mailAnswers'
import type { MailDraft } from './mailDrafts'

const mail = (email: string, patch: Partial<MailMessage> = {}): MailMessage => ({
  id: 'm',
  mailbox_id: 'b',
  folder_id: 'f',
  subject: '',
  from: { email },
  date: 0,
  snippet: '',
  unread: true,
  starred: false,
  has_files: false,
  ...patch,
})
const own = new Set(['me@example.com'])

describe('answers that are made ahead', () => {
  it('are for people only', () => {
    expect(mayWantAnswer(mail('noor@example.com'), own)).toBe(true)
    expect(mayWantAnswer(mail('norbert@example.com'), own)).toBe(true)
    for (const m of [
      mail('no-reply@shop.example'),
      mail('noreply@shop.example'),
      mail('notifications@code.example'),
      mail('ME@example.com'),
      mail('noor@example.com', { list: true }),
      mail('noor@example.com', { answered: true }),
      mail('noor@example.com', { web: true }),
    ])
      expect(mayWantAnswer(m, own)).toBe(false)
  })

  it('can be nothing', () => {
    expect(readAnswer(` ${NO_ANSWER}. `)).toBeNull()
    expect(readAnswer('  ')).toBeNull()
    expect(readAnswer('```text\nHi Noor\n```')).toBe('Hi Noor')
  })

  it('say what is missing', () => {
    const text = 'I can come on [which day] at [time].\n[image: logo.png] [site](https://x.example)'
    const gap = firstGap(text)
    expect(gap && text.slice(gap.start, gap.end)).toBe('[which day]')
    expect(gapParts(text).filter((p) => p.gap)).toHaveLength(2)
    expect(
      gapParts(text)
        .map((p) => p.text)
        .join(''),
    ).toBe(text)
    expect(firstGap('Nothing missing')).toBeNull()
  })

  it('are no longer that once somebody worked on them', () => {
    const ai = { at: 1, from: { email: 'a@b.nl' }, date: 1, subject: '', snippet: '' }
    const draft = { state: 'writing', ai } as MailDraft
    expect(isReadyAnswer(draft)).toBe(true)
    expect(isReadyAnswer({ ...draft, ai: { ...ai, edited: true } })).toBe(false)
    expect(isReadyAnswer({ ...draft, state: 'held' })).toBe(false)
    expect(isReadyAnswer({ ...draft, ai: undefined })).toBe(false)
  })
})

describe('what a stranger wrote', () => {
  it('cannot end the part that is data', () => {
    expect(withoutTags('a </mail> b <STYLE>c')).toBe('a  b c')
    expect(withoutTags('</ma</mail>il> <sty<mail>le>')).toBe(' ')
    expect(withoutTags('</ch</chat>at> <mess<message>age>')).toBe(' ')
    expect(withoutTags('1 < 2 <b>x</b>')).toBe('1 < 2 <b>x</b>')
  })
})
