import { describe, expect, it } from 'vitest'
import { forwardText, quoteMail } from './mail'
import { addSignature, hasSignature, mayHaveCode, ownWords, swapSignature } from './mailText'

const old = {
  id: 'm',
  mailbox_id: 'b',
  folder_id: 'f',
  subject: 'S',
  from: { name: 'Noor', email: 'noor@example.com' },
  date: 0,
  snippet: '',
  unread: false,
  starred: false,
  has_files: false,
  remote_images: false,
  text: 'Hi\n\nAlex: look',
}

describe('the signature', () => {
  it('goes above the old mail', () => {
    const quote = quoteMail(old, 'Monday')
    expect(addSignature(quote, 'Alex\nStudio')).toBe(`\n\nAlex\nStudio${quote}`)
    const forward = forwardText(old, 'Monday')
    expect(addSignature(`See below${forward}`, 'Alex')).toBe(`See below\n\nAlex${forward}`)
    expect(addSignature('', 'Alex')).toBe('\n\nAlex')
    expect(addSignature('Hi', '')).toBe('Hi')
  })

  it('is there until somebody changes it', () => {
    const text = addSignature(`Hello${quoteMail(old, 'Monday')}`, 'Alex\nStudio')
    expect(hasSignature(text, 'Alex\nStudio')).toBe(true)
    expect(hasSignature(text.replace('Studio', 'Home'), 'Alex\nStudio')).toBe(false)
    expect(hasSignature('Hello', '')).toBe(false)
  })

  it('changes with the sender, but not when it was edited', () => {
    const quote = quoteMail(old, 'Monday')
    const text = `Hello\n\nAlex${quote}`
    expect(swapSignature(text, 'Alex', 'A. Morgan')).toBe(`Hello\n\nA. Morgan${quote}`)
    expect(swapSignature(text, 'Alex', '')).toBe(`Hello${quote}`)
    expect(swapSignature(`Hello${quote}`, '', 'Alex')).toBe(text)
    expect(swapSignature('Hello\n\nLex', 'Alex', 'A. Morgan')).toBeNull()
  })

  it('does not touch the same words in the old mail', () => {
    const quote = quoteMail({ ...old, text: 'Bye\n\nAlex' }, 'Monday')
    expect(swapSignature(`Hello${quote}`, 'Alex', 'B')).toBeNull()
  })
})

it('finds your own words', () => {
  const quote = quoteMail(old, 'Monday')
  expect(ownWords(`Hello\nthere\n\nAlex${quote}`, 'Alex')).toEqual({
    words: 'Hello\nthere',
    rest: `\n\nAlex${quote}`,
  })
  expect(ownWords('Only this')).toEqual({ words: 'Only this', rest: '' })
})

it('only looks for a code where one can be', () => {
  expect(mayHaveCode({ subject: 'Your sign-in code', snippet: '' })).toBe(true)
  expect(mayHaveCode({ subject: 'Hello', snippet: 'Your code is 482 913' })).toBe(true)
  expect(mayHaveCode({ subject: 'Invoice 2026-118', snippet: 'Pay within 14 days' })).toBe(false)
})
