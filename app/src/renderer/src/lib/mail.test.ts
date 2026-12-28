import { describe, expect, it } from 'vitest'
import type { Mailbox, MailBody, MailMessage } from '@/api/mail'
import { contact } from '@/testing/fixtures'
import {
  boxLetters,
  addPeople,
  emailsIn,
  formatAddress,
  forwardSubject,
  listedMail,
  mailPeople,
  matchPeople,
  mergePage,
  parseAddresses,
  parseMailto,
  quoteMail,
  replyPeople,
  replySubject,
  sameMail,
  viewKey,
  viewQuery,
  webMailOf,
  waitsFor,
} from './mail'

const mail = (id: string, patch: Partial<MailMessage> = {}): MailMessage => ({
  id,
  mailbox_id: 'b1',
  folder_id: 'f1',
  subject: `Mail ${id}`,
  from: { name: 'Noor', email: 'noor@example.com' },
  date: 1000,
  snippet: '',
  unread: false,
  starred: false,
  has_files: false,
  ...patch,
})
const noor = { name: 'Noor', email: 'noor@example.com' }
const jan = { name: 'Jan', email: 'jan@example.com' }
const me = { name: 'Me', email: 'me@example.com' }

describe('mail in a web mailbox', () => {
  it('finds the key of a conversation, also from an older mail in it', () => {
    expect(webMailOf('m1')).toBeNull()
    expect(webMailOf('web:w1:a:b~c')).toEqual({ mailbox: 'w1', key: 'a:b~c' })
    expect(webMailOf('web:w1:a:b~0123456789abcdef')).toEqual({ mailbox: 'w1', key: 'a:b' })
    expect(listedMail('web:w1:a:b~0123456789abcdef')).toBe('web:w1:a:b')
    expect(listedMail('m1')).toBe('m1')
  })
})

describe('addresses', () => {
  it('reads names, quotes and several separators', () => {
    expect(parseAddresses('Noor <noor@example.com>, "Visser, Jan" <jan@x.nl>; piet@x.nl')).toEqual({
      people: [
        { name: 'Noor', email: 'noor@example.com' },
        { name: 'Visser, Jan', email: 'jan@x.nl' },
        { email: 'piet@x.nl' },
      ],
      rest: '',
    })
  })
  it('gives back what is no address', () => {
    expect(parseAddresses('noo, jan@x.nl')).toEqual({
      people: [{ email: 'jan@x.nl' }],
      rest: 'noo',
    })
  })
  it('writes an address that reads back the same', () => {
    const odd = { name: 'Visser, Jan', email: 'jan@x.nl' }
    expect(formatAddress(odd)).toBe('"Visser, Jan" <jan@x.nl>')
    expect(parseAddresses(formatAddress(odd)).people).toEqual([odd])
  })
  it('keeps every address once', () =>
    expect(addPeople([noor], [{ email: 'NOOR@example.com' }, jan])).toEqual([noor, jan]))
  it('finds the addresses in a pasted list', () =>
    expect(emailsIn('A@x.nl\nb@x.nl, a@x.nl\n<c@x.nl> no@pe')).toEqual([
      'a@x.nl',
      'b@x.nl',
      'c@x.nl',
    ]))
})

describe('parseMailto', () => {
  it('reads all fields', () => {
    expect(
      parseMailto(
        'mailto:a@x.nl,b%40x.nl?subject=Hi%20there&cc=c@x.nl&body=One%0D%0ATwo+3&to=d@x.nl',
      ),
    ).toEqual({
      to: [{ email: 'a@x.nl' }, { email: 'b@x.nl' }, { email: 'd@x.nl' }],
      cc: [{ email: 'c@x.nl' }],
      bcc: [],
      subject: 'Hi there',
      text: 'One\nTwo+3',
    })
  })
  it('keeps a subject on one line and survives bad escapes', () => {
    expect(parseMailto('mailto:?subject=a%0D%0ABcc:%20x@x.nl')?.subject).toBe('a Bcc: x@x.nl')
    expect(parseMailto('MAILTO:a@x.nl?subject=100%')?.subject).toBe('100%')
  })
  it('is only for mailto', () => expect(parseMailto('https://x.nl')).toBeNull())
})

describe('answers', () => {
  it('goes to reply-to when there is one', () => {
    expect(replyPeople(mail('1', { reply_to: [jan] }), me.email, false).to).toEqual([jan])
  })
  it('answers everyone but yourself', () => {
    const m = mail('1', { to: [me, jan], cc: [{ email: 'ME@example.com' }, { email: 'c@x.nl' }] })
    expect(replyPeople(m, me.email, true)).toEqual({ to: [noor, jan], cc: [{ email: 'c@x.nl' }] })
  })
  it('goes on with the same people after your own mail', () => {
    expect(replyPeople(mail('1', { from: me, to: [jan] }), me.email, false).to).toEqual([jan])
  })
  it('never writes to somebody twice, or to yourself', () => {
    const NOOR = { email: noor.email.toUpperCase() }
    const ME = { email: 'Me@Example.com' }
    expect(replyPeople(mail('1', { cc: [NOOR, jan] }), me.email, true)).toEqual({
      to: [noor],
      cc: [jan],
    })
    const own = mail('1', { from: me, to: [ME, jan], cc: [noor] })
    expect(replyPeople(own, me.email, true)).toEqual({ to: [jan], cc: [noor] })
    expect(replyPeople(mail('1', { reply_to: [jan, ME] }), me.email, false).to).toEqual([jan])
    expect(replyPeople(mail('1', { from: me, to: [ME] }), me.email, false).to).toEqual([ME])
  })
  it('adds Re and Fwd once', () => {
    expect(replySubject('Hello')).toBe('Re: Hello')
    expect(replySubject('Antw: Hello')).toBe('Antw: Hello')
    expect(replySubject('AW: Hello')).toBe('AW: Hello')
    expect(replySubject('Sv [2]: Hello')).toBe('Sv [2]: Hello')
    expect(forwardSubject('FW: Hello')).toBe('FW: Hello')
    expect(forwardSubject('Re: Hello')).toBe('Fwd: Re: Hello')
  })
  it('quotes the old mail below an empty line', () => {
    const body = { ...mail('1'), text: 'One\n\n> Two\n\n', remote_images: false } as MailBody
    expect(quoteMail(body, 'Monday')).toBe('\n\nOn Monday, Noor wrote:\n> One\n>\n>> Two\n')
  })
})

describe('lists', () => {
  const known = (...list: MailMessage[]) => Object.fromEntries(list.map((m) => [m.id, m]))
  const a = mail('a', { date: 5 })
  const b = mail('b', { date: 4 })
  const c = mail('c', { date: 3 })
  const d = mail('d', { date: 2 })

  it('keeps older pages below a first page that was read again', () => {
    expect(mergePage(['b', 'c', 'd'], [a, b], true, known(a, b, c, d))).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
  })
  it('drops what is gone from the first page', () => {
    expect(mergePage(['a', 'b', 'c'], [a, c], false, known(a, b, c))).toEqual(['a', 'c'])
  })
  it('leaves the open mail in place when it no longer fits', () => {
    expect(mergePage(['a', 'b', 'c'], [a, c], false, known(a, b, c), 'b')).toEqual(['a', 'b', 'c'])
  })
  it('puts a mail that came back where the core has it', () => {
    const back = mail('d', { date: 2, returned_at: 9 })
    expect(mergePage(['a', 'b'], [back, a, b], false, known(a, b, back))).toEqual(['d', 'a', 'b'])
    expect(mergePage(['d', 'a', 'b', 'c'], [back, a], true, known(a, b, c, back))).toEqual([
      'd',
      'a',
      'b',
      'c',
    ])
  })
  it('asks a folder without its mailbox', () => {
    const view = { mailbox: 'b1', folder: 'f1', filter: 'unread', search: ' x ' } as const
    expect(viewQuery(view)).toEqual({ folder: 'f1', q: 'x', unread: 1 })
    expect(viewKey(view)).toBe(viewKey({ ...view, search: 'x' }))
  })
  it('knows a mail that got a new id', () => {
    expect(sameMail(a, { ...a, id: 'new', folder_id: 'f2' })).toBe(true)
    expect(sameMail(a, { ...a, id: 'new', subject: 'Other' })).toBe(false)
  })
})

describe('suggestions', () => {
  const own = new Set([me.email])
  const sent = mail('1', { from: me, to: [jan] })
  const got = mail('2')
  const list = mailPeople(
    [sent, got, mail('3', { from: { email: 'no-reply@shop.nl' } })],
    [
      {
        ...contact('c1', 'Piet'),
        identities: [
          { account_id: 'a', network: 'slack', remote_id: 'U1', name: 'Piet', handle: 'piet@x.nl' },
        ],
      },
    ],
    own,
  )
  it('puts people you wrote to first and leaves out robots and yourself', () => {
    expect(list.map((p) => p.email)).toEqual(['jan@example.com', 'noor@example.com', 'piet@x.nl'])
  })
  it('matches the start of names and addresses', () => {
    expect(matchPeople(list, 'pi', [])).toEqual([{ name: 'Piet', email: 'piet@x.nl' }])
    expect(matchPeople(list, 'example', [jan]).map((p) => p.email)).toEqual(['noor@example.com'])
    expect(matchPeople(list, ' ', [])).toEqual([])
  })
})

describe('boxLetters', () => {
  it('tells addresses of one person apart', () => {
    const letters = (name: string): string => boxLetters({ name })
    expect(letters('alex@studio.example')).toBe('AS')
    expect(letters('alex@home.co.uk')).toBe('AH')
    expect(letters('alex@student.college.example')).toBe('AC')
    expect(letters('Studio | Office')).toBe('SO')
  })
})

describe('waitsFor', () => {
  const box = (id: string, state: string, session_of?: string): Mailbox =>
    ({ id, state, session_of }) as Mailbox
  it('sends a shared mailbox to the one with the sign-in, only while that one waits too', () => {
    const own = box('me', 'needs_password')
    const info = box('info', 'needs_password', 'me')
    expect(waitsFor('info', [own, info])).toBe(own)
    expect(waitsFor('me', [own, info])).toBeNull()
    expect(waitsFor('info', [box('me', 'connected'), info])).toBeNull()
    expect(waitsFor('info', [own, box('info', 'connected', 'me')])).toBeNull()
  })
})
