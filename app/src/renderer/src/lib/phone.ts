import type { Contact, ContactCard, Identity, Person } from '@/api/types'
import { displayName } from './files'

/**
 * Whether what a network shows of someone is a phone number. Only with the country code: a row of
 * digits can also be the ID of an account.
 */
export function isPhone(handle: string | undefined): handle is string {
  if (!handle || !/^\+[\d\s()./-]+$/.test(handle)) return false
  const digits = handle.replace(/\D/g, '').length
  return digits >= 7 && digits <= 15
}

const digitsOf = (number: string): string => number.replace(/\D/g, '')

/** The phone numbers of someone on all their networks, each once. */
export function phonesOf(identities: Pick<Identity, 'handle'>[]): string[] {
  const found = new Map<string, string>()
  for (const { handle } of identities)
    if (isPhone(handle) && !found.has(digitsOf(handle))) found.set(digitsOf(handle), handle)
  return [...found.values()]
}

/**
 * The card to share of someone, or null when no number is known. It has the name the network gives,
 * not the one you gave them in Atrium: that one is only for you.
 */
export function cardOf(identities: Pick<Identity, 'handle' | 'name'>[]): ContactCard | null {
  const phones = phonesOf(identities)
  if (phones.length === 0) return null
  const names = identities.map((i) => ({ name: displayName(i.name).trim(), handle: i.handle }))
  const named = names.filter((n) => n.name && !isPhone(n.name))
  const name = (named.find((n) => isPhone(n.handle)) ?? named[0])?.name ?? phones[0]!
  return { name, phones: phones.map((number) => ({ number })) }
}

/** Someone whose number can be shared, under the name you know them by. */
export interface Shareable {
  name: string
  avatar_url?: string
  card: ContactCard
}

/** Everyone with a phone number, by name: your contacts, then who else the networks know. */
export function shareable(contacts: Contact[], people: Person[]): Shareable[] {
  const seen = new Set<string>()
  const found: Shareable[] = []
  const add = (name: string, avatar_url: string | undefined, card: ContactCard) => {
    const numbers = card.phones.map((p) => digitsOf(p.number))
    if (numbers.every((n) => seen.has(n))) return
    numbers.forEach((n) => seen.add(n))
    found.push({ name: displayName(name).trim() || card.name, avatar_url, card })
  }
  for (const c of contacts) {
    const card = cardOf(c.identities)
    if (card) add(c.display_name, c.avatar_url, card)
  }
  for (const p of people) {
    const card = p.is_me ? null : cardOf([p])
    if (card) add(p.name, p.avatar_url, card)
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

/** Contact cards as text, for a network without them; the core writes the same. */
export function cardsText(cards: ContactCard[]): string {
  return cards
    .map((c) =>
      [...new Set([c.name, c.org, ...c.phones.map((p) => p.number), ...(c.emails ?? [])])]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')
}
