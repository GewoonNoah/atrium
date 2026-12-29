import { groupBoxes } from './mailGroups'
import type {
  Mailbox,
  MailAddress,
  MailBody,
  MailFolder,
  MailMessage,
  MailQuery,
  MailRole,
} from '@/api/mail'
import type { Contact } from '@/api/types'
import { initials } from './colors'
import { LABEL_COLORS } from './labels'

export type MailFilter = 'all' | 'unread' | 'starred' | 'files'

/** What the list shows: all inboxes, one mailbox (its inbox), or one folder of it. */
export interface MailPlace {
  mailbox: string | null
  folder: string | null
  /** Show the provider's page over this list, for example to sign in to Outlook. */
  inPage?: boolean
  /** Without a mailbox: this folder of all of them together. */
  role?: MailRole
}

/** The folders that are also there for all mailboxes together. */
export const TOGETHER = ['drafts', 'sent', 'archive', 'junk', 'trash'] as const satisfies MailRole[]

export const ALL_INBOXES: MailPlace = { mailbox: null, folder: null }

export interface MailView extends MailPlace {
  filter: MailFilter
  search: string
}

/**
 * Mail in a web mailbox: most of what can be done with it is in the page. The page only knows whole
 * conversations, so the older mails of one ("web:<mailbox>:<key>~<which>") have its key too.
 */
export function webMailOf(id: string): { mailbox: string; key: string } | null {
  const [, mailbox, key] = /^web:([^:]+):([^]+?)(?:~[0-9a-f]{16})?$/.exec(id) ?? []
  return mailbox && key ? { mailbox, key } : null
}

/** Whether the page of this mailbox can give files, move mail to a folder and flag it: Outlook, not Gmail. */
export const pageDoesMore = (box: Pick<Mailbox, 'provider'> | undefined): boolean =>
  !!box && box.provider !== 'gmail-web'

/** Whether Atrium itself writes from this mailbox. For Outlook on the web it sends through the page. */
export const writesHere = (box: Pick<Mailbox, 'kind' | 'provider'> | undefined): boolean =>
  box?.kind === 'imap' || pageDoesMore(box)

/** Outlook opens in the shared list unless the person explicitly opened its page. */
export const inAtrium = (
  box: Pick<Mailbox, 'kind' | 'provider'> | undefined,
  place?: MailPlace,
): boolean => box?.kind === 'imap' || (!place?.inPage && pageDoesMore(box))

/** What a list has for a mail: an older mail in the page of a web mailbox goes with its conversation. */
export function listedMail(id: string): string {
  const web = webMailOf(id)
  return web ? `web:${web.mailbox}:${web.key}` : id
}

/** The button that opens a mail in the page of its mailbox. */
export const pageLabel = (box: Pick<Mailbox, 'provider'> | undefined): string =>
  box?.provider === 'outlook' || box?.provider === 'outlook-live' || box?.provider === 'owa'
    ? 'Open in Outlook'
    : box?.provider === 'gmail-web'
      ? 'Open in Gmail'
      : 'Open in its page'

export const viewKey = (v: MailView): string =>
  [v.mailbox ?? '', v.folder ?? v.role ?? '', v.filter, v.search.trim()].join('\n')

/** The question to the core that belongs to a list. */
export function viewQuery(v: MailView): MailQuery {
  return {
    mailbox: v.folder ? undefined : (v.mailbox ?? undefined),
    folder: v.folder ?? undefined,
    role: v.role,
    q: v.search.trim() || undefined,
    unread: v.filter === 'unread' ? 1 : undefined,
    starred: v.filter === 'starred' ? 1 : undefined,
    files: v.filter === 'files' ? 1 : undefined,
  }
}

export const sortBoxes = (boxes: Mailbox[]): Mailbox[] =>
  groupBoxes([...boxes].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)))

/** A colour for every mailbox, also when the person picked none. */
export function boxColor(box: Pick<Mailbox, 'id' | 'color'>): string {
  if (box.color) return box.color
  let h = 0
  for (const c of box.id) h = (h * 31 + c.charCodeAt(0)) | 0
  return LABEL_COLORS[Math.abs(h) % LABEL_COLORS.length] ?? '#64748B'
}

/**
 * The letters of a mailbox. One that is only known by its address gets a letter of the person and
 * one of the domain: addresses of the same person often start with the same letters.
 */
export function boxLetters(box: Pick<Mailbox, 'name'>): string {
  const [local, domain] = box.name.trim().split('@')
  if (!local || !domain || /\s/.test(box.name.trim())) return initials(box.name) ?? '@'
  const labels = domain.split('.')
  labels.pop()
  // example.co.uk
  if (labels.length > 1 && /^(co|com|org|net|ac|gov)$/i.test(labels.at(-1) ?? '')) labels.pop()
  const first = (text = ''): string => /[\p{L}\p{N}]/u.exec(text)?.[0] ?? ''
  return (first(local) + first(labels.at(-1))).toUpperCase() || '@'
}

/** Who a mail from this mailbox is from, as others see it. */
export const senderLine = (box: Pick<Mailbox, 'sender' | 'email'>): string =>
  box.sender ? `${box.sender} <${box.email}>` : box.email

const FOLDER_NAMES: Record<MailRole, string> = {
  inbox: 'Inbox',
  drafts: 'Drafts',
  sent: 'Sent',
  archive: 'Archived',
  junk: 'Junk',
  trash: 'Trash',
}

export const folderName = (f: Pick<MailFolder, 'name' | 'role'>): string =>
  f.role ? FOLDER_NAMES[f.role] : f.name

/** Outlook gives the path in folder and leaves folder_id empty. Its inbox has no path. */
export function messageFolder(
  m: MailMessage,
  folders?: readonly MailFolder[],
): MailFolder | undefined {
  if (m.web && !m.folder) return folders?.find((f) => f.role === 'inbox')
  return folders?.find((f) => f.id === (m.web ? m.folder : m.folder_id))
}

/** Where the core puts a message in a list. */
export const placeOf = (m: Pick<MailMessage, 'date' | 'returned_at'>): number =>
  m.returned_at || m.date

const newestFirst = (a: MailMessage, b: MailMessage): number =>
  placeOf(b) - placeOf(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/**
 * The ids of a list after its first page was read again. Older pages that were already on screen
 * stay below it, and so does the open message when it no longer fits the filter: a mail must not
 * vanish while someone reads it.
 */
export function mergePage(
  old: readonly string[],
  page: readonly MailMessage[],
  more: boolean,
  known: Record<string, MailMessage>,
  keep: string | null = null,
): string[] {
  const fresh = new Set(page.map((m) => m.id))
  const last = page.at(-1)
  const rest = old.flatMap((id) => {
    const m = known[id]
    if (!m || fresh.has(id)) return []
    const older = more && !!last && newestFirst(last, m) < 0
    return older || id === keep ? [m] : []
  })
  if (rest.length === 0) return page.map((m) => m.id)
  return [...page, ...rest].sort(newestFirst).map((m) => m.id)
}

/** Whether two messages are the same mail. A move on the server gives a mail a new id. */
export const sameMail = (a: MailMessage, b: MailMessage): boolean =>
  a.id === b.id ||
  (a.mailbox_id === b.mailbox_id &&
    a.date === b.date &&
    a.subject === b.subject &&
    a.from.email === b.from.email)

export const personName = (a: MailAddress): string => a.name?.trim() || a.email

/** "Noor Visser <noor@example.com>", quoted where a name would break the list. */
export function formatAddress({ name, email }: MailAddress): string {
  const n = name?.trim()
  if (!n || n === email) return email
  return `${/[,;<>"@()]/.test(n) ? `"${n.replace(/["\\]/g, '')}"` : n} <${email}>`
}

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]+$/

export const isEmail = (value: string): boolean => EMAIL.test(value.trim())

/** Splits "Noor <noor@x.nl>, jan@x.nl" in people; what is not an address comes back as `rest`. */
export function parseAddresses(text: string): { people: MailAddress[]; rest: string } {
  const people: MailAddress[] = []
  const rest: string[] = []
  for (const part of text.match(/(?:"[^"]*"|[^,;\n"])+/g) ?? []) {
    const raw = part.trim()
    if (!raw) continue
    const named = /^(.*?)\s*<([^<>]+)>$/.exec(raw)
    const email = (named?.[2] ?? raw).trim()
    if (!isEmail(email)) {
      rest.push(raw)
      continue
    }
    const name = named?.[1]?.replace(/^"|"$/g, '').trim()
    people.push(name ? { name, email } : { email })
  }
  return { people, rest: rest.join(', ') }
}

/** Adds people to a list, each address once. */
export function addPeople(list: readonly MailAddress[], more: readonly MailAddress[]) {
  const out = [...list]
  for (const p of more) {
    if (!out.some((o) => o.email.toLowerCase() === p.email.toLowerCase())) out.push(p)
  }
  return out
}

export interface MailtoFields {
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  text: string
}

const unescape = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Reads a mailto: address (RFC 6068). A plus is a plus there, not a space. */
export function parseMailto(url: string): MailtoFields | null {
  const m = /^mailto:([^?#]*)(?:\?([^#]*))?/i.exec(url.trim())
  if (!m) return null
  const people = (raw: string): MailAddress[] => parseAddresses(unescape(raw)).people
  const out: MailtoFields = { to: people(m[1] ?? ''), cc: [], bcc: [], subject: '', text: '' }
  for (const pair of (m[2] ?? '').split('&')) {
    const at = pair.indexOf('=')
    if (at < 0) continue
    const key = pair.slice(0, at).toLowerCase()
    const raw = pair.slice(at + 1)
    if (key === 'to' || key === 'cc' || key === 'bcc') out[key] = addPeople(out[key], people(raw))
    else if (key === 'subject') out.subject = unescape(raw).replace(/[\r\n]+/g, ' ')
    else if (key === 'body') out.text = unescape(raw).replace(/\r\n?/g, '\n')
  }
  return out
}

const withPrefix = (subject: string, prefix: string, seen: RegExp): string =>
  seen.test(subject) ? subject : `${prefix} ${subject}`.trim()

/** The same as ReplySubject of the core, which lib/core.test.ts checks. */
export const replySubject = (subject: string): string =>
  withPrefix(subject, 'Re:', /^\s*(re|antw|aw|sv)\s*(\[\d+\])?:/i)

export const forwardSubject = (subject: string): string =>
  withPrefix(subject, 'Fwd:', /^\s*(fwd?|wg|doorst)\s*:/i)

/** Who gets the answer. An answer to your own mail goes to the people you wrote to. */
export function replyPeople(
  m: MailMessage,
  own: string,
  all: boolean,
): { to: MailAddress[]; cc: MailAddress[] } {
  const me = own.toLowerCase()
  const others = (list: MailAddress[] | undefined): MailAddress[] =>
    (list ?? []).filter((a) => a.email.toLowerCase() !== me)
  const mine = m.from.email.toLowerCase() === me
  const asked = mine ? (m.to ?? []) : m.reply_to?.length ? m.reply_to : [m.from]
  // Your own address can be among them. Only when there is nobody else the answer is for yourself.
  const first = others(asked).length > 0 ? others(asked) : asked
  if (!all) return { to: addPeople([], first), cc: [] }
  const to = addPeople(addPeople([], first), mine ? [] : others(m.to))
  const cc = others(m.cc).filter(
    (a) => !to.some((t) => t.email.toLowerCase() === a.email.toLowerCase()),
  )
  return { to, cc: addPeople([], cc) }
}

/** What an answer starts with: room to write, then the old mail with a line in front of it. */
export function quoteMail(m: MailBody, when: string): string {
  const lines = (m.text ?? '').replace(/\s+$/, '').split('\n')
  const quoted = lines.map((l) => (l.startsWith('>') ? `>${l}` : l ? `> ${l}` : '>')).join('\n')
  return `\n\n${`On ${when}, ${personName(m.from)} wrote:`}\n${quoted}\n`
}

export function forwardText(m: MailBody, when: string): string {
  const people = (list: MailAddress[] | undefined): string =>
    (list ?? []).map(formatAddress).join(', ')
  const head = [
    '---------- Forwarded message ----------',
    `From: ${formatAddress(m.from)}`,
    `Date: ${when}`,
    `Subject: ${m.subject}`,
    `To: ${people(m.to)}`,
    ...(m.cc?.length ? [`Cc: ${people(m.cc)}`] : []),
  ]
  return `\n\n${head.join('\n')}\n\n${(m.text ?? '').trimEnd()}\n`
}

/**
 * People to suggest while typing an address: those from mail first, the ones seen most on top,
 * then contacts from the chats that have an email address.
 */
export function mailPeople(
  messages: Iterable<MailMessage>,
  contacts: Iterable<Contact>,
  own: ReadonlySet<string>,
): MailAddress[] {
  const found = new Map<string, { person: MailAddress; count: number }>()
  const add = (a: MailAddress, weight: number): void => {
    const key = a.email.toLowerCase()
    if (own.has(key) || !isEmail(a.email) || /^(no|do.?not).?reply@/i.test(a.email)) return
    const had = found.get(key)
    if (!had) found.set(key, { person: { ...a }, count: weight })
    else {
      had.count += weight
      if (!had.person.name && a.name) had.person.name = a.name
    }
  }
  for (const m of messages) {
    const mine = own.has(m.from.email.toLowerCase())
    if (!mine) add(m.from, 1)
    // Someone you wrote to counts more than someone who writes to many.
    for (const a of [...(m.to ?? []), ...(m.cc ?? [])]) add(a, mine ? 3 : 0.1)
  }
  for (const c of contacts) {
    for (const i of c.identities) {
      const email = [i.handle, i.remote_id].find((v) => v && isEmail(v))
      if (email) add({ name: c.display_name, email }, 0.5)
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count).map((f) => f.person)
}

const fold = (v: string): string =>
  v
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

export function matchPeople(
  people: readonly MailAddress[],
  query: string,
  taken: readonly MailAddress[],
  max = 6,
): MailAddress[] {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const out: MailAddress[] = []
  for (const p of people) {
    if (out.length >= max) break
    if (taken.some((t) => t.email.toLowerCase() === p.email.toLowerCase())) continue
    const parts = fold(`${p.name ?? ''} ${p.email}`).split(/[\s.@_-]+/)
    const email = p.email.toLowerCase()
    if (words.every((w) => email.startsWith(w) || parts.some((x) => x.startsWith(w)))) out.push(p)
  }
  return out
}

/** Every address in a pasted text, for adding several mailboxes at once. */
export const emailsIn = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s,;<>]+/)
      .filter(isEmail)
      .map((e) => e.toLowerCase()),
  ),
]

/**
 * The mailbox to sign in to first, for a shared one that only waits for that: then it opens by
 * itself. Null when this mailbox needs something of its own.
 */
export function waitsFor(id: string, boxes: readonly Mailbox[]): Mailbox | null {
  const box = boxes.find((b) => b.id === id)
  if (!box?.session_of || box.state !== 'needs_password') return null
  return boxes.find((b) => b.id === box.session_of && b.state === 'needs_password') ?? null
}
