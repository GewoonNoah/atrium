import type { Mailbox, MailAddress } from '@/api/mail'
import type { Contact } from '@/api/types'
import { withoutCompany } from './colors'
import { isEmail } from './mail'

/**
 * Which person in the chats an email address belongs to. Some networks know it; for the others the
 * person says it once, and that stays on this computer.
 */
const KEY = 'atrium.mail.people'

/** What was read last, because every row of a list asks for it. */
let lastText: string | null = null
let lastLinks: Record<string, string[]> = {}

function links(): Record<string, string[]> {
  let text: string | null = null
  try {
    text = localStorage.getItem(KEY)
  } catch {
    // Storage may be unavailable.
  }
  if (text !== lastText) {
    lastText = text
    lastLinks = parseLinks(text)
  }
  return lastLinks
}

function parseLinks(text: string | null): Record<string, string[]> {
  try {
    const raw: unknown = JSON.parse(text ?? '{}')
    if (!raw || typeof raw !== 'object') return {}
    return Object.fromEntries(
      Object.entries(raw).filter((e): e is [string, string[]] => Array.isArray(e[1])),
    )
  } catch {
    return {}
  }
}

export const isLinked = (email: string): boolean => !!links()[email.toLowerCase()]?.length

/** Remembers that an address belongs to a contact; null forgets every link of the address. */
export function linkPerson(email: string, contact: string | null): void {
  const key = email.toLowerCase()
  const { [key]: old = [], ...rest } = links()
  const next = contact ? { ...rest, [key]: [...new Set([...old, contact])] } : rest
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage may be unavailable; then it asks again.
  }
}

/** The contacts with this address: one for each network when they are not merged. */
export function contactsOf(email: string, contacts: readonly Contact[]): Contact[] {
  const key = email.toLowerCase()
  const own = links()[key] ?? []
  return contacts.filter(
    (c) =>
      own.includes(c.id) ||
      c.identities.some((i) =>
        [i.handle, i.remote_id].some((v) => v && isEmail(v) && v.toLowerCase() === key),
      ),
  )
}

/** The addresses of a contact: those a network knows, and those that somebody linked. */
export function emailsOf(contact: Contact): string[] {
  const known = contact.identities.flatMap((i) => {
    const email = [i.handle, i.remote_id].find((v) => v && isEmail(v))
    return email ? [email.toLowerCase()] : []
  })
  const linked = Object.entries(links()).flatMap(([email, ids]) =>
    ids.includes(contact.id) ? [email] : [],
  )
  return [...new Set([...known, ...linked])]
}

const same = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/** With more people of one name than this, the name says nothing. */
const MAX_SAME = 5

/**
 * Everybody can have an address here, so it says nothing about who is a colleague. The same as
 * freeMail of the core, which lib/core.test.ts checks.
 */
const PUBLIC_MAIL =
  /^((gmail|googlemail|icloud|me|mac|aol|msn|mail|zoho|fastmail|proton|protonmail)\.(com|me)|(outlook|hotmail|live|yahoo|ymail|gmx|web|yandex)(\.[a-z]+)+|(ziggo|kpnmail|kpnplanet|planet|hetnet|xs4all|solcon|home|casema|upcmail|telfort|tele2)\.nl|(t-online|freenet)\.de|(orange|free|wanadoo|laposte|sfr)\.fr)$/

/** Contacts with this full name. A first name alone says nothing. */
export function sameNameContacts(
  name: string | undefined,
  contacts: readonly Contact[],
): Contact[] {
  const wanted = same(withoutCompany(name ?? ''))
  if (!wanted.includes(' ')) return []
  const found = contacts.filter((c) => same(c.display_name) === wanted)
  return found.length > MAX_SAME ? [] : found
}

interface Known {
  byEmail: Map<string, Contact[]>
  byName: Map<string, Contact[]>
}

/** Lists ask this for every row, and there can be thousands of contacts. */
const indexes = new WeakMap<object, Known>()

function indexOf(contacts: Readonly<Record<string, Contact>>): Known {
  const have = indexes.get(contacts)
  if (have) return have
  const known: Known = { byEmail: new Map(), byName: new Map() }
  const add = (map: Map<string, Contact[]>, key: string, c: Contact): void => {
    const list = map.get(key)
    if (!list) map.set(key, [c])
    else if (!list.includes(c)) list.push(c)
  }
  for (const c of Object.values(contacts)) {
    // Only what can give a photo.
    if (!c.avatar_url) continue
    add(known.byName, same(c.display_name), c)
    for (const i of c.identities)
      for (const v of [i.handle, i.remote_id])
        if (v && isEmail(v)) add(known.byEmail, v.toLowerCase(), c)
  }
  indexes.set(contacts, known)
  return known
}

export const domainOf = (email: string): string =>
  email.slice(email.lastIndexOf('@') + 1).toLowerCase()

/** The same name on several networks is one person; twice on one network it is two. */
function onePerson(list: Contact[]): boolean {
  const networks = list.flatMap((c) => [...new Set(c.identities.map((i) => i.network))])
  return new Set(networks).size === networks.length
}

/**
 * The picture of who a mail is from, out of what is on this computer already: the logo of an own
 * mailbox, or the photo of a contact. The logo of an organisation is apart from this, see MailFace.
 * Anyone can write any name in a mail, so a name only counts for a colleague: an
 * address at the domain of one of the mailboxes.
 */
export function faceOf(
  { name, email }: MailAddress,
  contacts: Readonly<Record<string, Contact>>,
  boxes: readonly Pick<Mailbox, 'email' | 'logo'>[],
): string | undefined {
  const key = email.toLowerCase()
  if (!key) return undefined
  const logo = boxes.find((b) => b.logo && b.email.toLowerCase() === key)?.logo
  if (logo) return logo
  const linked = links()
    [key]?.map((id) => contacts[id]?.avatar_url)
    .find(Boolean)
  if (linked) return linked
  const known = indexOf(contacts)
  const photo = known.byEmail.get(key)?.[0]?.avatar_url
  if (photo) return photo
  const domain = domainOf(key)
  if (PUBLIC_MAIL.test(domain) || !boxes.some((b) => domainOf(b.email) === domain)) return undefined
  const wanted = same(withoutCompany(name ?? ''))
  const found = wanted.includes(' ') ? (known.byName.get(wanted) ?? []) : []
  return onePerson(found) ? found[0]?.avatar_url : undefined
}
