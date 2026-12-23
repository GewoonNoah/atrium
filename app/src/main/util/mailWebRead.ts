/**
 * Makes sense of what the page of a web mailbox shows. The page script only collects; the
 * judgement is here, where it can be tested. Pure, no electron imports.
 *
 * The page speaks the language of the person, so names are lists of words in several languages and
 * there is always another way to tell when none of them fits.
 */
import type { MailWebBox, MailWebFolder, MailWebJob, MailWebState } from '../../shared/ipc'
import { parseMailDate } from './mailWebDate'
import { onProvider } from './mailWebUrls'

export interface FolderFact {
  name: string
  title: string
  label: string
  text: string
  icon: string
  selected: boolean
  /** How deep it is in the tree of folders. */
  depth?: number
}

export interface PageFacts {
  url: string
  title: string
  /** The page asks for a name or a password. */
  asksSignIn: boolean
  /** The mail itself is there: folders or messages. */
  app: boolean
  lang: string
  /** There is something in the search field, so the list is no folder. */
  searching: boolean
  tabs: { name: string; selected: boolean }[]
  /** Someone is writing a mail. */
  composing: boolean
  folders: FolderFact[]
}

/** A piece of text in a row, in reading order. */
export interface Leaf {
  text: string
  title: string
  bold: boolean
}

export interface RawRow {
  key: string
  label: string
  selected: boolean
  leaves: Leaf[]
  /** What the page says by itself, when it does. */
  unread?: boolean
  from?: string
  subject?: string
  snippet?: string
  date?: string
}

export interface MailRow {
  key: string
  from: string
  subject: string
  snippet: string
  date_text: string
  /** 0 when nothing could be made of the text. */
  date: number
  unread: boolean
}

export interface FieldFact {
  found: boolean
  emails: string[]
  /** How many people are in it; the page may show only their names. */
  people: number
}

export interface ComposeFacts {
  open: boolean
  to: FieldFact
  cc: FieldFact
  bcc: FieldFact
  subject: string | null
  body: string
  /** Every email address on the page outside the text of the mail. */
  emails: string[]
}

export interface Notices {
  composing: boolean
  live: string[]
  /** All text, only when the page shows little else. */
  text: string
}

const INBOX = [
  'inbox',
  'postvak in',
  'posteingang',
  'boîte de réception',
  'bandeja de entrada',
  'posta in arrivo',
  'caixa de entrada',
  'a receber',
  'indbakke',
  'inkorgen',
  'innboks',
  'saapuneet',
  'skrzynka odbiorcza',
  'doručená pošta',
  'gelen kutusu',
]

const UNREAD =
  'unread|ongelezen|ungelesen(?:e[nr]?)?|non lue?s?|no leídos?|non lett[oaie]|não lidas?|ulæst|oläst'

/** Buttons of the page by what they are called. Matched against the whole name. */
export const COMMANDS = {
  archive: '^(archive|archiveren|archivieren|archiver|archivar|archivia|arquivar)$',
  trash:
    '^(delete|verwijderen|löschen|supprimer|eliminar|elimina|excluir)( (this|dit|deze|diese|ce|cette|este)\\b.*)?$',
  seen: '^(mark as read|markeren als gelezen|als gelezen markeren|als gelesen markieren|marquer comme lu|marcar como leído|read ?/ ?unread|gelezen ?/ ?ongelezen|gelesen ?/ ?ungelesen)$',
  unread:
    '^(mark as unread|markeren als ongelezen|als ongelezen markeren|als ungelesen markieren|marquer comme non lu|marcar como no leído|read ?/ ?unread|gelezen ?/ ?ongelezen|gelesen ?/ ?ungelesen)$',
  send: '^(send|verzenden|versturen|senden|envoyer|enviar|invia)$',
  reply: '^(reply|beantwoorden|antwoorden|antworten|répondre|responder|rispondi)$',
  replyAll:
    '^(reply (to )?all|allen (be)?antwoorden|iedereen beantwoorden|allen antworten|répondre à tous|responder a todos|rispondi a tutti)$',
  // Not the button with the filters: "Search filters, All folders, 0 filters applied".
  everywhere:
    '^(search|zoek(en)?|suchen?|rechercher|buscar|cerca|procurar|pesquisar)\\b[^,]*\\b(all|alle|allen|tous|todas|todos|tutte)\\b',
} as const

const SENT = [
  /\b(message|e-?mail|mail)( has been| was)? sent\b/i,
  /\b(bericht|e-?mail)( is| werd)? (verzonden|verstuurd)\b/i,
  /\b(nachricht|e-?mail)( wurde)? gesendet\b/i,
  /\bmessage (a été )?envoyé\b/i,
  /\b(mensaje|correo) enviado\b/i,
]

const SAVED = [
  /\bdraft (was )?saved\b/i,
  /\bsaved (to|in) drafts\b/i,
  /\bconcept(bericht)? (is )?opgeslagen\b/i,
  /\bentwurf (wurde )?gespeichert\b/i,
  /\bbrouillon enregistré\b/i,
  /\bborrador guardado\b/i,
]

/** The same as one pattern, for the page: it can say so in plain text next to the mail. */
export const SAVED_WORDS = SAVED.map((pattern) => pattern.source).join('|')

const TIME = /\b\d{1,2}[:.]\d{2}\b/
const DAY = /\b\d{1,4}[-/.]\d{1,2}([-/.]\d{2,4})?\b/

export const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim()

const toNumber = (text: string): number => Number(text.replace(/\D/g, '').slice(0, 7))

/** "Inbox - 1,024 items (12 unread)", "Inbox 12 unread" or the 12 next to the name. */
export function countIn(folder: FolderFact): number {
  for (const text of [folder.title, folder.label]) {
    const inside = /\((\d[\d.,'\s]*)[^)]*\)/.exec(text)
    if (inside?.[1]) return toNumber(inside[1])
    const word = new RegExp(`(\\d[\\d.,']*)\\s*(?:${UNREAD})`, 'i').exec(text)
    if (word?.[1]) return toNumber(word[1])
  }
  const beside = /\d[\d.,']*/.exec(folder.text)
  return beside ? toNumber(beside[0]) : 0
}

function inboxOf(folders: FolderFact[], url: string): FolderFact | undefined {
  const named = (value: string): boolean => {
    const text = tidy(value).toLowerCase()
    return INBOX.some((name) => text === name || text.startsWith(`${name} `))
  }
  const path = decodeURIComponent(url.replace(/%(?![0-9a-f]{2})/gi, '%25')).toLowerCase()
  const atInbox = /\/mail\/(\d+\/)?([^/]+@[^/]+\/)?(inbox(\/|$)|\?|$)/.test(path)
  return (
    folders.find((f) => named(f.name)) ??
    folders.find((f) => named(f.title) || named(f.label)) ??
    folders.find((f) => /^(mail)?inbox$/i.test(f.icon)) ??
    // A language that is not in the list: the page opens in the inbox.
    (atInbox ? folders.find((f) => f.selected) : undefined)
  )
}

const FOCUSED =
  /^(focused|prioriteit|met prioriteit|relevant|prioritaires?|prioritarios?|evidenza|posta in evidenza|destaques?|fokus(erad|erede|eret)?)$/i
const OTHER =
  /^(other|overige?|andere|sonstige|autres?|otros|altr[oai]|altra posta|outr[oa]s?|andet|övrigt|annet)$/i

export type InboxTab = 'focused' | 'other' | ''

/** Outlook can split the inbox in two. Each part is a list of its own; null when there is one list. */
export function inboxTabs(
  facts: PageFacts,
): { focused: string; other: string; selected: InboxTab } | null {
  const bare = (name: string): string => tidy(name.replace(/[\d.,()+]+/g, ' '))
  const focused = facts.tabs.find((tab) => FOCUSED.test(bare(tab.name)))
  const other = facts.tabs.find((tab) => OTHER.test(bare(tab.name)))
  if (!focused || !other) return null
  const selected = other.selected ? 'other' : focused.selected ? 'focused' : ''
  return { focused: focused.name, other: other.name, selected }
}

/** The tabs that are selected, without counts. The same names give the same `all`. */
export function tabsOf(facts: PageFacts): { all: string; selected: string } {
  const names = (tabs: PageFacts['tabs']): string =>
    JSON.stringify(tabs.map((tab) => tidy(tab.name.replace(/[\d.,()+]+/g, ' '))))
  return { all: names(facts.tabs), selected: names(facts.tabs.filter((tab) => tab.selected)) }
}

/** What opens the inbox in the tree of the page. */
export function inboxKey(facts: PageFacts): string | null {
  const inbox = inboxOf(facts.folders, facts.url)
  return inbox ? `${facts.folders.indexOf(inbox)}|${tidy(inbox.title || inbox.label)}` : null
}

/** Whether the list in the page is the inbox, and not another folder or what a search found. */
export function showsInbox(box: Pick<MailWebBox, 'provider'>, facts: PageFacts): boolean {
  if (facts.searching) return false
  if (box.provider === 'gmail-web') {
    // Promotions and the like are tabs of the inbox. The first is what Gmail itself calls new mail.
    const at = facts.tabs.findIndex((tab) => tab.selected)
    return at <= 0 && /^(#inbox)?$/.test(hashOf(facts.url))
  }
  const inbox = inboxOf(facts.folders, facts.url)
  return !!inbox && facts.folders.some((f) => f.selected) && inbox.selected
}

const hashOf = (url: string): string => (url.includes('#') ? url.slice(url.indexOf('#')) : '')

export function unreadIn(facts: PageFacts): number | null {
  const inbox = inboxOf(facts.folders, facts.url)
  if (inbox) return countIn(inbox)
  const title = /^\((\d[\d.,]*)\+?\)/.exec(facts.title)
  return title?.[1] ? toNumber(title[1]) : null
}

/** "elsewhere" is a page that is not the mail: a sign-in, unless it is only passing by. */
export function readFacts(
  box: MailWebBox,
  facts: PageFacts,
): {
  status: Exclude<MailWebState['status'], 'asleep' | 'failed'> | 'elsewhere'
  unread: number | null
  /** Only when the mail is there; undefined keeps what was known. */
  folders?: MailWebFolder[]
} {
  if (!onProvider(box, facts.url)) {
    if (!facts.url || facts.url === 'about:blank') return { status: 'loading', unread: null }
    return { status: facts.asksSignIn ? 'signed_out' : 'elsewhere', unread: null }
  }
  if (facts.app) {
    const folders = foldersOf(box, facts)
    return { status: 'ready', unread: unreadIn(facts), ...(folders.length ? { folders } : {}) }
  }
  return { status: facts.asksSignIn ? 'signed_out' : 'loading', unread: null }
}

/** Folders that are headings of the tree, or something else than a folder. */
const NOT_FOLDERS =
  /^(favou?rites?|favorieten|favoriten|favoris|favoritos|preferiti|folders?|mappen|ordner|dossiers|carpetas|cartelle|pastas|groups?|groepen|gruppen|groupes|grupos|gruppi|grupper|search folders?|zoekmappen|suchordner|dossiers de recherche|categories|categorie[eë]n|kategorien|catégories|categorías|categorie|categorias)$/i

/** "Inbox - 1,024 items (12 unread)" is "Inbox". */
const COUNT_WORDS =
  /(\s*[-–(]\s*\d|\s+\d[\d.,']*\s*(unread|ongelezen|ungelesen|non lus?|no le[ií]dos?|non letti|n[aã]o lidos?|items?|berichten|elementen|elemente|éléments)\b).*$/i

function nameOfFolder(f: FolderFact): string {
  // A title is the name; a year can be one. Elsewhere a number is the count, not the name.
  const title = tidy(tidy(f.title).replace(COUNT_WORDS, ''))
  if (title) return title
  const label = tidy(tidy(f.label).replace(COUNT_WORDS, ''))
  if (label && !/^\d/.test(label)) return label
  const own = tidy(f.text.replace(/\d[\d.,']*\s*$/, ''))
  if (own) return own
  // The page's own word ("sentitems"), better than nothing.
  return f.name ? f.name.charAt(0).toUpperCase() + f.name.slice(1) : ''
}

const GMAIL_FOLDERS: [string, string][] = [
  ['#inbox', 'Inbox'],
  ['#starred', 'Starred'],
  ['#snoozed', 'Snoozed'],
  ['#sent', 'Sent'],
  ['#drafts', 'Drafts'],
  ['#imp', 'Important'],
  ['#all', 'All mail'],
  ['#spam', 'Spam'],
  ['#trash', 'Trash'],
]

/**
 * The folders of the page, in the order and depth it shows them. A page that sleeps keeps what was
 * known, so this is only for a page where the mail is.
 */
export function foldersOf(box: Pick<MailWebBox, 'provider'>, facts: PageFacts): MailWebFolder[] {
  if (box.provider === 'gmail-web') {
    const at = hashOf(facts.url).split('?')[0] || '#inbox'
    const inbox = unreadIn(facts) ?? 0
    return GMAIL_FOLDERS.map(([key, name]) => ({
      key,
      name,
      unread: key === '#inbox' ? inbox : 0,
      depth: 0,
      selected: at === key,
    }))
  }
  const found = new Map<string, MailWebFolder>()
  facts.folders.forEach((f, index) => {
    const name = nameOfFolder(f)
    if (!name || NOT_FOLDERS.test(name) || name.length > 80) return
    // A folder can be there twice, in the favourites and in the tree: the tree is the later one.
    found.set(name.toLowerCase(), {
      key: `${index}|${name}`,
      name,
      unread: countIn(f),
      depth: f.depth ?? 0,
      selected: f.selected,
    })
  })
  const list = [...found.values()]
  const top = Math.min(...list.map((f) => f.depth))
  return list
    .map((f) => ({ ...f, depth: Math.min(f.depth - top, 4) }))
    .sort((a, b) => Number(a.key.split('|')[0]) - Number(b.key.split('|')[0]))
    .slice(0, 60)
}

const isDate = (leaf: Leaf): boolean =>
  TIME.test(leaf.title) ||
  (leaf.text.length <= 24 && (TIME.test(leaf.text) || DAY.test(leaf.text)) && !/@/.test(leaf.text))

/** A row in the order sender, subject, date and first words, wherever the date is. */
export function parseRow(raw: RawRow, lang = '', now = Date.now()): MailRow {
  // Only a title with a time is sure to be the date; a subject can look like one.
  const date =
    raw.leaves.find((l) => TIME.test(l.title)) ?? raw.leaves.slice(1).find((l) => isDate(l))
  const texts = raw.leaves.filter((leaf) => leaf !== date)
  const named = texts.findIndex((leaf) => /\S@\S/.test(leaf.title))
  const [sender, subject, ...rest] = texts.slice(Math.max(0, named))
  const address = sender && /[^\s<>;,]+@[^\s<>;,]+/.exec(sender.title)?.[0]
  const shownFrom =
    address && !sender.text.includes(address) ? `${sender.text} <${address}>` : (sender?.text ?? '')

  let unread = raw.unread
  if (unread === undefined) {
    // The states come before the sender: "Unread Collapsed Has attachments Sanne ...".
    const at = sender?.text ? raw.label.indexOf(sender.text) : -1
    const states = at > 0 ? raw.label.slice(0, at) : raw.label.slice(0, 24)
    unread = new RegExp(`(^|\\s)(${UNREAD})(\\s|,|$)`, 'i').test(states) || !!subject?.bold
  }
  const dateText = tidy(raw.date ?? (date ? date.title || date.text : ''))
  return {
    key: raw.key,
    from: tidy(raw.from ?? shownFrom),
    subject: tidy(raw.subject ?? subject?.text ?? ''),
    snippet: tidy(raw.snippet ?? rest.map((leaf) => leaf.text).join(' ')).slice(0, 500),
    date_text: dateText,
    date: parseMailDate(dateText, lang, now),
    unread,
  }
}

const says = (patterns: RegExp[], notices: Notices): boolean =>
  [...notices.live, ...(notices.composing ? [] : [notices.text])].some((text) =>
    patterns.some((pattern) => pattern.test(text)),
  )

export const saysSent = (notices: Notices): boolean => says(SENT, notices)
export const saysSaved = (notices: Notices): boolean => says(SAVED, notices)

const lines = (text: string): string[] =>
  text
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .map(tidy)
    .filter(Boolean)

/** Whether the text is in the body line by line; blank lines and a signature do not matter. */
export function bodyHas(body: string, text: string): boolean {
  const wanted = lines(text)
  const shown = lines(body)
  if (wanted.length === 0) return true
  return shown.some((_, at) => wanted.every((line, i) => shown[at + i] === line))
}

type Mail = NonNullable<MailWebJob['mail']>

function missingPeople(field: FieldFact, wanted: { email: string }[]): boolean {
  if (wanted.length === 0) return field.people > 0 || field.emails.length > 0
  const seen = new Set(field.emails.map((email) => email.toLowerCase()))
  const asked = new Set(wanted.map(({ email }) => email.toLowerCase()))
  // Names without addresses: then at least the number of people has to be right.
  if (seen.size === 0) return field.people !== asked.size
  // Someone who was not asked for is as wrong as someone who is missing.
  return seen.size !== asked.size || [...asked].some((email) => !seen.has(email))
}

/** What on the page is not yet as asked. Nothing is sent while this is not empty. */
export function notAsAsked(
  page: ComposeFacts,
  mail: Mail,
): ('to' | 'cc' | 'bcc' | 'subject' | 'body')[] {
  const wrong: ('to' | 'cc' | 'bcc' | 'subject' | 'body')[] = []
  for (const kind of ['to', 'cc', 'bcc'] as const) {
    if (missingPeople(page[kind], mail[kind])) wrong.push(kind)
  }
  if (tidy(page.subject ?? '') !== tidy(mail.subject)) wrong.push('subject')
  if (!bodyHas(page.body, mail.text)) wrong.push('body')
  return wrong
}
