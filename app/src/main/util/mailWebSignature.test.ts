import { describe, expect, it } from 'vitest'
import { parseJob } from './mailWebArgs'
import { signatureAfter, signatureIn, type ComposeFacts } from './mailWebRead'
import { asksAccount, pickScript } from './passwordFill'

const field = { found: true, emails: [], people: 0 }
const page = (body: string, more: Partial<ComposeFacts> = {}): ComposeFacts => ({
  ...{ open: true, to: field, cc: field, bcc: field, subject: '', body, emails: [] },
  ...more,
})

describe('signatures in the page', () => {
  it('sees whether the page put one there', () => {
    expect(signatureIn(page('Hi\n\u200b'), 'Hi', false)).toBe('none')
    expect(signatureIn(page('Hi\n\nAlex'), 'Hi', false)).toBe('page')
    expect(signatureIn(page('Hi', { signed: true }), 'Hi', false)).toBe('page')
    // Below an answer is the old mail.
    expect(signatureIn(page('Hi\nFrom: Noor'), 'Hi', true)).toBe('unknown')
    expect(signatureIn(page('Hi\nFrom: Noor', { own: 'Hi' }), 'Hi', true)).toBe('none')
  })
  it('does not write the closing twice', () => {
    const signature = 'Kind regards,\nAlex\n\n[image: Logo]'
    expect(signatureAfter('Hi', signature)).toBe(`\n\n${signature}`)
    expect(signatureAfter('Hi\n\nKind regards,\n', signature)).toBe('\nAlex\n\n[image: Logo]')
    expect(signatureAfter(`Hi\n\n${signature}`, signature)).toBe('')
    expect(signatureAfter('He wrote Kind regards,', signature)).toBe(`\n\n${signature}`)
  })
  it('takes only a real picture from the core', () => {
    const mail = { to: [], cc: [], bcc: [], subject: 'Hi', text: 'Hi' }
    const job = { id: '1', mailbox_id: 'a', action: 'draft', mail, signature: '[image: Logo]' }
    const picture = { name: 'Logo', type: 'image/png', width: 400, data: 'AAAA' }
    expect(parseJob({ ...job, picture })?.picture).toEqual(picture)
    for (const bad of [{ type: 'image/svg+xml' }, { data: '"><b>' }, { width: 5000 }, { name: '' }])
      expect(parseJob({ ...job, picture: { ...picture, ...bad } })).toBeNull()
  })
})

describe('choosing the account', () => {
  it('only does so at the sign-in of Microsoft', () => {
    expect(asksAccount('https://login.microsoftonline.com/common/oauth2/authorize')).toBe(true)
    expect(asksAccount('https://login.microsoftonline.com.evil.example/')).toBe(false)
  })
  it('puts the address in the script as text', () => {
    expect(pickScript('a"+x()+"@example.com')).toContain(String.raw`"a\"+x()+\"@example.com"`)
  })
})
