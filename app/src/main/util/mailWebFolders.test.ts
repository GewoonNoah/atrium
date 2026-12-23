import { describe, expect, it } from 'vitest'
import type { MailWebBox } from '../../shared/ipc'
import {
  foldersNamed,
  foldersOf,
  readFacts,
  stepTo,
  type FolderFact,
  type PageFacts,
} from './mailWebRead'

const owa: MailWebBox = {
  id: 'a',
  name: 'SGPJ',
  provider: 'outlook',
  url: 'https://outlook.office.com/mail/',
  session: 'a',
}
const gmail: MailWebBox = {
  ...owa,
  provider: 'gmail-web',
  url: 'https://mail.google.com/mail/u/0/',
}

const folder = (title: string, more: Partial<FolderFact> = {}): FolderFact => ({
  name: '',
  title,
  label: '',
  text: '',
  icon: '',
  selected: false,
  depth: 1,
  ...more,
})
const page = (folders: FolderFact[], url = owa.url): PageFacts => ({
  url,
  title: 'Mail',
  asksSignIn: false,
  app: true,
  lang: 'nl',
  searching: false,
  tabs: [],
  composing: false,
  folders,
})

describe('foldersOf', () => {
  it('names a folder by its title, without the numbers, and counts what is unread', () => {
    const list = foldersOf(
      owa,
      page([
        folder('Postvak IN - 1.024 items (12 ongelezen)', { selected: true }),
        folder('Verzonden items'),
        folder('Concepten', { label: 'Concepten 3 items' }),
      ]),
    )
    expect(list.map((f) => [f.name, f.unread, f.selected])).toEqual([
      ['Postvak IN', 12, true],
      ['Verzonden items', 0, false],
      ['Concepten', 0, false],
    ])
  })
  it('keeps the order and the depth of the tree, and one of each name', () => {
    const list = foldersOf(
      owa,
      page([
        folder('Favorieten', { depth: 1 }),
        folder('Postvak IN', { depth: 2 }), // in the favourites
        folder('Mappen', { depth: 1 }),
        folder('Postvak IN', { depth: 2 }),
        folder('Sponsors', { depth: 2 }),
        folder('2026', { depth: 3 }),
      ]),
    )
    expect(list.map((f) => [f.name, f.depth])).toEqual([
      ['Postvak IN', 0],
      ['Sponsors', 0],
      ['2026', 1],
    ])
    expect(list.map((f) => f.key)).toEqual(['Postvak IN', 'Sponsors', 'Sponsors > 2026'])
  })
  it('has Gmail folders that open by their address', () => {
    const list = foldersOf(gmail, page([], 'https://mail.google.com/mail/u/0/#sent'))
    expect(list.find((f) => f.selected)).toMatchObject({ key: '#sent', name: 'Sent' })
    expect(list[0]).toMatchObject({ key: '#inbox', name: 'Inbox' })
  })
  it('comes with what is read from the page, only when the mail is there', () => {
    expect(readFacts(owa, page([folder('Postvak IN (3 ongelezen)')])).folders).toHaveLength(1)
    expect(readFacts(owa, { ...page([]), app: false }).folders).toBeUndefined()
  })
})

/** The rows as Outlook has them: flat, with a level, below the favourites and the mailbox. */
const at = (level: number, title: string, more: Partial<FolderFact> = {}): FolderFact =>
  folder(title, { level, depth: 0, ...more })
const tree = (inboxOpen: boolean): FolderFact[] => [
  at(1, 'Favorieten', { expanded: true }),
  at(2, 'Postvak IN - 5 items (1 ongelezen)', { selected: true }),
  at(1, 'me@example.com', { expanded: true }),
  at(2, 'Postvak IN - 5 items (1 ongelezen)', { expanded: inboxOpen }),
  ...(inboxOpen
    ? [
        at(3, 'Klanten - 0 items (0 ongelezen)', { expanded: true }),
        at(4, 'Molen - 3 items (0 ongelezen)'),
        at(4, 'Molen Groep - 7 items (2 ongelezen)'),
      ]
    : []),
  at(2, 'Archief - 1.035 items (0 ongelezen)'),
  at(1, 'ga naar groepen'),
]

describe('the tree of Outlook', () => {
  it('leaves out the favourites and the mailbox itself, and names a folder by its path', () => {
    const list = foldersOf(owa, page(tree(true)))
    expect(list.map((f) => [f.key, f.depth, f.open, f.total, f.selected])).toEqual([
      ['Postvak IN', 0, true, 5, true],
      ['Postvak IN > Klanten', 1, true, 0, false],
      ['Postvak IN > Klanten > Molen', 2, undefined, 3, false],
      ['Postvak IN > Klanten > Molen Groep', 2, undefined, 7, false],
      ['Archief', 0, undefined, 1035, false],
    ])
  })
  it('knows what is thrown away, and not by a folder of the same name inside another', () => {
    const roles = (...rows: FolderFact[]): unknown[] =>
      foldersOf(owa, page([at(1, 'me@example.com', { expanded: true }), ...rows])).map(
        (f) => f.role,
      )
    expect(
      roles(
        at(2, 'Verwijderde items - 3 items (0 ongelezen)', { expanded: true }),
        at(3, 'Spam - 1 items (0 ongelezen)'),
        at(2, 'Ongewenste e-mail - 0 items (0 ongelezen)'),
        at(2, 'Papierkorb', { name: 'deleteditems' }),
        at(2, 'Spamfilters - 1 items (0 ongelezen)'),
      ),
    ).toEqual(['trash', undefined, 'junk', 'trash', undefined])
  })
  it('opens what a folder is in before the folder', () => {
    const wanted = 'Postvak IN > Klanten > Molen'
    expect(stepTo(page(tree(false)), wanted, 'open')).toMatchObject({
      press: expect.stringMatching(/^3\|Postvak IN/) as string,
      how: 'expand',
    })
    expect(stepTo(page(tree(true)), wanted, 'open')).toMatchObject({
      press: expect.stringMatching(/^5\|Molen - 3/) as string,
      how: 'open',
    })
    expect(stepTo(page(tree(true)), 'Postvak IN', 'expand')).toBe('there')
  })
  it('finds a folder by its whole name, never by a part of it', () => {
    const list = foldersOf(owa, page(tree(true)))
    expect(foldersNamed(list, 'molen').map((f) => f.key)).toEqual(['Postvak IN > Klanten > Molen'])
    expect(foldersNamed(list, 'klanten > molen groep')).toHaveLength(1)
    expect(foldersNamed(list, 'Bun')).toEqual([])
  })
})
