import type { ContactCard, Identity } from '@/api/types'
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
