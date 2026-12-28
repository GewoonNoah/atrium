import { describe, expect, it } from 'vitest'
import type { MailWebBox } from '../../shared/ipc'
import {
  COMMANDS,
  bodyHas,
  countIn,
  goesOnWith,
  inboxKey,
  inboxTabs,
  inboxTotal,
  isSentIn,
  inSentItems,
  missingIn,
  notAsAsked,
  parseRow,
  readFacts,
  saysSaved,
  saysSent,
  sentFolder,
  showsInbox,
  unreadIn,
  unreadRows,
  wholeInbox,
  type ComposeFacts,
  type FolderFact,
  type PageFacts,
} from './mailWebRead'

const box: MailWebBox = {
  ...{ id: 'm', name: 'Work', provider: 'outlook', session: 'm' },
  url: 'https://outlook.office.com/mail/',
}
const folder = (more: Partial<FolderFact>): FolderFact => ({
  ...{ name: '', title: '', label: '', text: '', icon: '', selected: false },
  ...more,
})
const facts = (more: Partial<PageFacts>): PageFacts => ({
  ...{ url: box.url, title: 'Mail', asksSignIn: false, app: true, composing: false, folders: [] },
  ...{ lang: 'en', searching: false, tabs: [] },
  ...more,
})

describe('how much mail there is', () => {
  it('comes from the folder, also when the list is empty', () => {
    const inbox = (title: string) => facts({ folders: [folder({ title, selected: true })] })
    expect(inboxTotal(inbox('Postvak IN - 3 items (3 ongelezen)'))).toBe(3)
    expect(inboxTotal(inbox('Inbox - 0 items (0 unread)'))).toBe(0)
    expect(inboxTotal(inbox('Inbox'))).toBeUndefined()
  })
})

describe('new mail that is not in the list', () => {
  const at = Date.parse('2026-12-24T10:15:00Z')
  const row = (key: string, date = at, unread = true) => ({ key, date, unread })
  const now = (count: number, ...rows: ReturnType<typeof row>[]) => ({
    ...{ count, rows: unreadRows(rows) },
  })

  it('is what the count has more than the list', () => {
    const before = now(1, row('a'))
    expect(missingIn(before, now(2, row('b'), row('a')))).toBe(0)
    expect(missingIn(before, now(2, row('a')))).toBe(1)
    expect(missingIn(before, now(3, row('b'), row('a')))).toBe(1)
  })
  it('knows a new mail in a conversation, and one that was marked as unread', () => {
    expect(missingIn(now(1, row('a')), now(2, row('a', at + 3600_000)))).toBe(0)
    expect(missingIn(now(0, row('a', at, false)), now(1, row('a')))).toBe(0)
  })
  it('does not take a time with seconds for another mail', () => {
    expect(missingIn(now(1, row('a')), now(2, row('a', at + 27_000)))).toBe(1)
  })
})

describe('unread', () => {
  it('reads the number in every form and language', () => {
    expect(countIn(folder({ title: 'Inbox - 1,024 items (12 unread)' }))).toBe(12)
    expect(countIn(folder({ title: 'Postvak IN - 1.024 items (1.012 ongelezen)' }))).toBe(1012)
    expect(countIn(folder({ title: 'Posteingang – 30 Elemente (5 ungelesen)' }))).toBe(5)
    expect(countIn(folder({ label: 'Inbox 7 unread' }))).toBe(7)
    expect(countIn(folder({ text: 'Inbox 99+ unread' }))).toBe(99)
    expect(countIn(folder({ title: 'Inbox - 1,024 items', text: 'Inbox' }))).toBe(0)
  })
  it('takes the inbox, not the folder before it', () => {
    const drafts = folder({ name: 'concepten', text: 'Concepten 4' })
    const inbox = folder({ name: 'postvak in', text: 'Postvak IN 2' })
    expect(unreadIn(facts({ folders: [drafts, inbox] }))).toBe(2)
  })
  it('finds the inbox in a language it does not know', () => {
    const folders = [
      folder({ text: 'Vázlatok 4' }),
      folder({ text: 'Beérkezett üzenetek 3', selected: true }),
    ]
    expect(unreadIn(facts({ folders }))).toBe(3)
    const elsewhere = 'https://outlook.office.com/mail/drafts'
    expect(unreadIn(facts({ folders, url: elsewhere }))).toBeNull()
    expect(unreadIn(facts({ folders, url: elsewhere, title: '(6) Mail' }))).toBe(6)
  })
})

describe('readFacts', () => {
  it('knows signed in, signed out and in between', () => {
    const status = (more: Partial<PageFacts>) => readFacts(box, facts(more)).status
    expect(status({})).toBe('ready')
    expect(status({ app: false })).toBe('loading')
    expect(status({ app: false, asksSignIn: true })).toBe('signed_out')
    expect(status({ url: 'https://login.microsoftonline.com/x', app: false })).toBe('elsewhere')
    expect(status({ url: 'https://sso.example.org/', asksSignIn: true })).toBe('signed_out')
    expect(status({ url: 'about:blank' })).toBe('loading')
  })
})

describe('the inbox', () => {
  const tab = (name: string, selected = false) => ({ name, selected })
  it('recognises sent mail by role or by the full path of a top-level folder', () => {
    expect(inSentItems({ action: 'list', folder: 'sent' })).toBe(true)
    expect(inSentItems({ action: 'list', path: 'Verzonden items' })).toBe(true)
    expect(inSentItems({ action: 'list', path: 'Archive > Sent Items' })).toBe(false)
    expect(inSentItems({ action: 'search', folder: 'sent' })).toBe(false)
  })
  it('only opens a whole conversation from Sent Items on the idle page', () => {
    const read = { action: 'read', whole: true } as const
    const near = { path: 'Verzonden items', subject: 'Letter' }
    expect(inSentItems({ ...read, near })).toBe(true)
    expect(inSentItems({ ...read, near: { folder: 'sent' } })).toBe(true)
    expect(inSentItems({ ...read, near: { ...near, text: 'Letter' } })).toBe(false)
    expect(inSentItems({ ...read, near: { path: 'Archive > Sent Items' } })).toBe(false)
    expect(inSentItems({ action: 'read', near })).toBe(false)
    expect(inSentItems({ action: 'seen', near })).toBe(false)
  })
  it('only picks a single top-level Sent Items folder', () => {
    const inbox = folder({ text: 'Postvak IN', level: 2 })
    const sent = folder({ title: 'Verzonden items - 12 items', level: 2 })
    const nested = folder({ text: 'Sent Items', level: 3 })
    const pick = (...folders: FolderFact[]) => sentFolder(facts({ folders }))
    expect(pick(inbox, nested)).toBeNull()
    expect(pick(inbox, nested, sent)?.key).toBe('Verzonden items')
    expect(pick(inbox, sent, folder({ text: 'Gesendete Elemente', level: 2 }))).toBeNull()
    expect(pick(inbox, folder({ text: 'Sent Items 2025', title: 'Sent Items 2025' }))).toBeNull()
  })
  it('knows the two parts that Outlook makes of it, and no other tabs', () => {
    const tabs = [tab('Prioriteit 3', true), tab('Overige')]
    expect(inboxTabs(facts({ tabs }))).toEqual({
      ...{ focused: 'Prioriteit 3', other: 'Overige', selected: 'focused' },
    })
    const german = [tab('Relevant'), tab('Sonstige (12)', true)]
    expect(inboxTabs(facts({ tabs: german }))?.selected).toBe('other')
    expect(inboxTabs(facts({ tabs: [tab('Home', true), tab('View')] }))).toBeNull()
    expect(inboxTabs(facts({}))).toBeNull()
  })
  it('is not on the screen in another folder or in a search', () => {
    const inbox = folder({ name: 'inbox', text: 'Inbox', selected: true })
    const sent = folder({ name: 'sent items', text: 'Sent Items' })
    const shows = (more: Partial<PageFacts>) => showsInbox(box, facts(more))
    expect(shows({ folders: [inbox, sent] })).toBe(true)
    expect(shows({ folders: [inbox, sent], searching: true })).toBe(false)
    const other = [
      { ...inbox, selected: false },
      { ...sent, selected: true },
    ]
    expect(shows({ folders: other })).toBe(false)
    expect(shows({ folders: [] })).toBe(false)
    const gmail = (hash: string) =>
      showsInbox(
        { provider: 'gmail-web' },
        facts({ url: `https://mail.google.com/mail/u/0/${hash}` }),
      )
    const promotions = [tab('Primair'), tab('Reclame 3 nieuw', true)]
    const url = 'https://mail.google.com/mail/u/0/#inbox'
    expect(showsInbox({ provider: 'gmail-web' }, facts({ url, tabs: promotions }))).toBe(false)
    expect([gmail('#inbox'), gmail(''), gmail('#sent'), gmail('#inbox/abc')]).toEqual([
      ...[true, true, false, false],
    ])
  })
  it('is only empty or whole when something says so', () => {
    const still = { busy: false, fits: true, reading: false }
    const inbox = (title: string) => [folder({ name: 'inbox', title, selected: true })]
    const tabs = [tab('Focused', true), tab('Other')]
    const whole = (rows: number, more: Partial<PageFacts>, list = {}, provider = box.provider) =>
      wholeInbox({ provider }, facts(more), rows, { ...still, ...list })

    const none = { folders: inbox('Inbox - 0 items') }
    expect([whole(0, none), whole(0, none, { busy: true, reading: true })]).toEqual([true, true])
    // There is mail, so the list did not load yet or a mail is in its place.
    const some = { folders: inbox('Inbox - 3 items (1 unread)') }
    expect(whole(0, some)).toBeNull()
    // Unless that mail can be in the other part.
    expect(whole(0, { ...some, tabs })).toBe(true)
    expect(whole(0, { ...some, tabs }, { busy: true })).toBeNull()
    const bare = { folders: inbox('') }
    expect([whole(0, bare), whole(0, bare, { reading: true })]).toEqual([true, null])

    expect(whole(2, some)).toBe(true)
    expect([whole(2, some, { fits: false }), whole(2, some, { busy: true })]).toEqual([
      false,
      false,
    ])
    expect(whole(2, some, {}, 'gmail-web')).toBe(false)
  })
})

describe('parseRow', () => {
  const leaf = (text: string, title = '', bold = false) => ({ text, title, bold })
  const raw = { key: 'k', selected: false }
  it('reads sender, subject, date and first words, wherever the date is', () => {
    const want = {
      ...{ key: 'k', from: 'Sanne <sanne@example.com>', subject: 'Meeting 10.30' },
      ...{ snippet: 'See you there', date_text: 'Tue 12/22/2026 10:33', unread: true },
      date: new Date(2026, 11, 22, 10, 33).getTime(),
    }
    const [from, subject, date, words] = [
      leaf('Sanne', 'sanne@example.com'),
      leaf('Meeting 10.30'),
      leaf('10:33', 'Tue 12/22/2026 10:33'),
      leaf('See you there'),
    ]
    const label = 'Ongelezen Samengevouwen Sanne Meeting'
    expect(parseRow({ ...raw, label, leaves: [from, date, subject, words] })).toEqual(want)
    expect(parseRow({ ...raw, label, leaves: [from, subject, words, date] })).toEqual(want)
  })
  it('is not misled by the word unread in a subject', () => {
    const leaves = [leaf('Sanne'), leaf('Unread books'), leaf('10:33')]
    const label = 'Collapsed Sanne Unread books 10:33'
    expect(parseRow({ ...raw, label, leaves }).unread).toBe(false)
  })
  it('uses bold where the page says nothing', () => {
    const leaves = [leaf('Sanne'), leaf('Hoi', '', true), leaf('22-12')]
    expect(parseRow({ ...raw, label: '', leaves })).toMatchObject({
      unread: true,
      date_text: '22-12',
    })
  })
  it('tells a flag by what its button would do', () => {
    const flag = (...buttons: string[]) =>
      parseRow({ ...raw, label: '', leaves: [], buttons }).starred
    expect(flag('Verwijderen', 'Vlag bij dit bericht verwijderen')).toBe(true)
    expect(flag('Mark message as complete')).toBe(true)
    expect(flag('Flag this message')).toBe(false)
    expect(flag('Delete')).toBeUndefined()
  })
  it('survives an empty row', () => {
    expect(parseRow({ ...raw, label: '', leaves: [] })).toMatchObject({ from: '', unread: false })
  })
})

describe('commands', () => {
  const is = (name: keyof typeof COMMANDS, text: string) =>
    new RegExp(COMMANDS[name], 'iu').test(text)
  it('knows the buttons and not the ones that look like them', () => {
    expect(is('trash', 'Verwijderen')).toBe(true)
    expect(is('trash', 'Delete this message')).toBe(true)
    expect(is('trash', 'Delete all')).toBe(false)
    expect(is('send', 'Send')).toBe(true)
    expect(is('send', 'Send later')).toBe(false)
    expect(is('send', 'Send anyway')).toBe(false)
    expect(is('seen', 'Mark as unread')).toBe(false)
    expect(is('unread', 'Als ungelesen markieren')).toBe(true)
  })
  it('puts a flag on and off with the button of the row only', () => {
    for (const name of ['Flag this message', 'Marquer ce message d’un indicateur']) {
      expect([is('star', name), is('unstar', name)]).toEqual([true, false])
    }
    for (const name of ['Vlag bij dit bericht verwijderen', 'Mark message as complete']) {
      expect([is('star', name), is('unstar', name)]).toEqual([false, true])
    }
    // This one does both.
    expect([is('star', 'Flag'), is('unstar', 'Flag')]).toEqual([false, false])
  })
})

describe('answering and searching', () => {
  const fits = (what: keyof typeof COMMANDS, name: string): boolean =>
    new RegExp(COMMANDS[what], 'iu').test(name)
  it('knows an answer to one from an answer to all', () => {
    for (const name of ['Reply', 'Beantwoorden', 'Antworten']) {
      expect([fits('reply', name), fits('replyAll', name)]).toEqual([true, false])
    }
    for (const name of ['Reply all', 'Allen beantwoorden', 'Allen antworten']) {
      expect([fits('reply', name), fits('replyAll', name)]).toEqual([false, true])
    }
  })
  it('knows the button to search in all folders, not the one with the filters', () => {
    expect(fits('everywhere', 'Zoeken in alle mappen')).toBe(true)
    expect(fits('everywhere', 'Search all folders')).toBe(true)
    expect(fits('everywhere', 'Zoekfilters, Alle mappen, 0 andere filters toegepast')).toBe(false)
    expect(fits('everywhere', 'Search filters, All folders, 0 filters')).toBe(false)
  })
  it('finds the inbox to go back to', () => {
    const folders = [folder({ title: 'Archief' }), folder({ title: 'Postvak IN - 0 items' })]
    expect(inboxKey(facts({ folders }))).toBe('1|Postvak IN - 0 items')
    expect(inboxKey(facts({}))).toBeNull()
  })
})

describe('notices', () => {
  const live = (text: string) => ({ composing: true, live: [text], text: '' })
  it('believes only a clear "sent"', () => {
    for (const yes of [
      'Message sent. Undo',
      'Your message has been sent.',
      'Bericht verzonden',
      'Uw bericht is verzonden.',
      'Ihre Nachricht wurde gesendet.',
    ]) {
      expect(saysSent(live(yes)), yes).toBe(true)
    }
    for (const no of [
      'Sending…',
      'Message could not be sent',
      'Your message was not sent',
      'Bericht is niet verzonden',
      'Nachricht konnte nicht gesendet werden',
      'Draft saved',
    ]) {
      expect(saysSent(live(no)), no).toBe(false)
    }
  })
  it('does not read the text of a mail that is still open', () => {
    const page = { live: [], text: 'Hi, the message was sent' }
    expect(saysSent({ ...page, composing: true })).toBe(false)
    expect(saysSent({ ...page, composing: false })).toBe(true)
  })
  it('knows a saved draft', () => {
    expect(saysSaved(live('Concept opgeslagen om 10:33'))).toBe(true)
    expect(saysSaved(live('Draft saved at 10:33 AM'))).toBe(true)
    expect(saysSaved(live('Entwurf gespeichert'))).toBe(true)
    expect(saysSaved(live('Saving…'))).toBe(false)
  })
})

describe('before sending', () => {
  const people = (...emails: string[]) => ({ found: true, emails, people: emails.length })
  const page: ComposeFacts = {
    ...{ open: true, to: people('a@example.com'), cc: people(), bcc: people(), subject: 'Hi' },
    ...{ body: 'Hello\n\nyou\n\nKind regards', emails: [] },
  }
  const mail = {
    to: [{ email: 'A@example.com' }],
    cc: [],
    bcc: [],
    subject: 'Hi',
    text: 'Hello\nyou',
  }
  it('accepts a page that is as asked, with a signature', () => {
    expect(notAsAsked(page, mail)).toEqual([])
  })
  it('sees who is missing, who is too many and who is in the wrong field', () => {
    const b = { email: 'b@example.com' }
    expect(notAsAsked(page, { ...mail, bcc: [b] })).toEqual(['bcc'])
    expect(notAsAsked({ ...page, cc: people('b@example.com') }, { ...mail, bcc: [b] })).toEqual([
      ...['cc', 'bcc'],
    ])
    expect(notAsAsked({ ...page, to: people('a@example.com', 'x@example.com') }, mail)).toEqual([
      'to',
    ])
  })
  it('counts people when the page shows only names', () => {
    expect(notAsAsked({ ...page, to: { found: true, emails: [], people: 1 } }, mail)).toEqual([])
    expect(notAsAsked({ ...page, to: { found: true, emails: [], people: 2 } }, mail)).toEqual([
      'to',
    ])
  })
  it('takes names beside addresses when their number is right, but nobody unknown', () => {
    const two = { ...mail, to: [{ email: 'a@example.com' }, { email: 'b@example.com' }] }
    const shows = (emails: string[], people: number): ComposeFacts => ({
      ...page,
      to: { found: true, emails, people },
    })
    expect(notAsAsked(shows(['a@example.com'], 2), two)).toEqual([])
    expect(notAsAsked(shows(['a@example.com'], 3), two)).toEqual(['to'])
    expect(notAsAsked(shows(['a@example.com', 'x@example.com'], 2), two)).toEqual(['to'])
  })
  it('wants the lines and the subject as they are', () => {
    expect(bodyHas('Hello you', 'Hello\nyou')).toBe(false)
    expect(bodyHas('Hello\u00a0 there\r\n\r\nyou', 'Hello there\nyou')).toBe(true)
    expect(notAsAsked({ ...page, subject: null }, mail)).toEqual(['subject'])
  })
})

describe('whether a mail went out', () => {
  const now = Date.UTC(2026, 11, 28, 12, 0, 30)
  const minute = now - 30_000
  const row = (key: string, date: number, subject = 'Plan', snippet = 'Hello Jan, see you') => ({
    ...{ key, date, subject, snippet },
  })
  const old = row('old', minute - 86_400_000, 'Other', 'Something else')
  const wanted = { subject: 'Plan', text: 'Hello Jan,\n\nsee you', since: now }
  const before = new Map([['old', old.date]])

  it('knows the new one, wherever the page keeps its row', () => {
    expect(isSentIn([row('new', minute), old], { ...wanted, before })).toBe(true)
    expect(isSentIn([old, row('new', minute)], { ...wanted, before })).toBe(true)
    expect(isSentIn([row('new', minute)], { ...wanted, before: new Map() })).toBe(true)
  })
  it('does not take another mail for it', () => {
    expect(isSentIn([old], { ...wanted, before })).toBe(false)
    expect(isSentIn([row('new', minute, 'Else'), old], { ...wanted, before })).toBe(false)
    // Older mail that came into view, with the same subject.
    expect(isSentIn([old, row('older', minute - 600_000)], { ...wanted, before })).toBe(false)
    // The same mail, sent before this one.
    const same = row('same', minute - 600_000)
    expect(isSentIn([same], { ...wanted, before: new Map([['same', same.date]]) })).toBe(false)
  })
  it('knows an answer by its conversation, time and words', () => {
    const answer = { ...wanted, key: 'talk', subject: '' }
    expect(isSentIn([row('talk', minute, 'Re: x')], answer)).toBe(true)
    expect(isSentIn([row('talk', minute - 600_000, 'Re: x')], answer)).toBe(false)
    expect(isSentIn([row('talk', minute, 'Re: x', 'Old words')], answer)).toBe(false)
    expect(isSentIn([row('other', minute, 'Re: x')], answer)).toBe(false)
  })
})

describe('questions of the page before it sends', () => {
  it('goes on after a reminder, and only then', () => {
    const buttons = ['Send', "Don't send"]
    expect(goesOnWith({ text: 'You may have forgotten to attach a file.', buttons })).toBe('Send')
    expect(
      goesOnWith({
        text: 'Bent u vergeten een bijlage toe te voegen?',
        buttons: ['Toch verzenden'],
      }),
    ).toBe('Toch verzenden')
    expect(goesOnWith({ text: 'This mail has a credit card number.', buttons })).toBeNull()
    expect(
      goesOnWith({ text: 'You may have forgotten to attach a file.', buttons: ['OK'] }),
    ).toBeNull()
  })
  it('finds the buttons for a new mail and to throw one away, not those of a conversation', () => {
    const is = (command: 'newMail' | 'discard', name: string): boolean =>
      new RegExp(COMMANDS[command], 'iu').test(name)
    for (const name of [
      'New mail',
      'New message',
      'Nieuwe e-mail',
      'Nieuw bericht',
      'Neue E-Mail',
    ]) {
      expect(is('newMail', name)).toBe(true)
    }
    for (const name of ['Discard', 'Concept verwijderen']) expect(is('discard', name)).toBe(true)
    for (const name of ['Delete', 'Verwijderen', 'Ignore', 'New folder']) {
      expect(is('newMail', name) || is('discard', name)).toBe(false)
    }
  })
})
