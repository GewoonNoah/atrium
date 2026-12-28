import { describe, expect, it } from 'vitest'
import type { MailWebNode } from '../../shared/ipc'
import { parseJob } from './mailWebArgs'
import { nodeWords, sameSign, signatureAfter, signatureIn, type ComposeFacts } from './mailWebRead'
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

describe('a signature with formatting', () => {
  const mail = { to: [], cc: [], bcc: [], subject: 'Hi', text: 'Hi' }
  const job = { id: '1', mailbox_id: 'a', action: 'draft', mail, signature: 'Alex' }
  const picture = { name: 'signature-1', type: 'image/png', width: 90, data: 'AAAA' }
  it('comes in the page as elements that only show something', () => {
    const formatted = [
      ['p', { style: 'margin:0' }, 'Alex ', ['a', { href: 'https://example.com' }, 'site']],
      '[image: signature-1]',
    ]
    const pictures = [{ ...picture, link: 'https://example.com' }]
    expect(parseJob({ ...job, formatted, pictures })).toMatchObject({ formatted, pictures })
    expect(nodeWords(parseJob({ ...job, formatted })?.formatted ?? [])).toBe(
      'Alex site[image: signature-1]',
    )
  })
  it('is refused when something in it can run or load', () => {
    for (const node of [
      ['script', {}, 'x()'],
      ['img', { src: 'https://example.com/x.png' }],
      ['p', { onclick: 'x()' }],
      ['a', { href: 'javascript:x()' }],
      ['p', { style: 'background:url(https://example.com)' }],
      ['p', { style: 'background:u\\72l(https://example.com)' }],
      ['p', { style: 'background:image-set("https://example.com" 1x)' }],
      ['p'],
      { p: 1 },
    ])
      expect(parseJob({ ...job, formatted: [node] })).toBeNull()
    const pictures = [{ ...picture, link: 'javascript:x()' }]
    expect(parseJob({ ...job, formatted: ['Alex'], pictures })).toBeNull()
  })
})

describe('the signature that somebody saw in Atrium', () => {
  const formatted: MailWebNode[] = [['p', {}, 'Kind regards, '], '[image: signature-1]']
  const pictures = [{ name: 'signature-1' }]
  it('is that of the page when it says the same', () => {
    const page = { text: 'Kind regards,\n\u200b', pictures: 1, sure: true }
    expect(sameSign(page, formatted, pictures)).toBe(true)
    expect(sameSign({ ...page, pictures: 0 }, formatted, pictures)).toBe(false)
    expect(sameSign({ ...page, text: 'Kind regards, Alex' }, formatted, pictures)).toBe(false)
    // Below it is the old mail, and nothing says where that starts.
    const all = { text: 'Kind regards,\nFrom: Noor', pictures: 3, sure: false }
    expect(sameSign(all, formatted, pictures)).toBe(true)
    expect(sameSign({ ...all, text: 'From: Noor' }, formatted, pictures)).toBe(false)
  })
  it('only comes with the text and with its formatting', () => {
    const mail = { to: [], cc: [], bcc: [], subject: 'Hi', text: 'Hi' }
    const job = { id: '1', mailbox_id: 'a', action: 'draft', mail, own_sign: true, body: ['Hi'] }
    expect(parseJob(job)).toMatchObject({ own_sign: true, keep_sign: false })
    expect(parseJob({ ...job, signature: 'Alex' })).toBeNull()
    expect(parseJob({ ...job, body: undefined })).not.toHaveProperty('own_sign')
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
