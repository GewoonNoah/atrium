import type { Contact, Identity, NetworkID } from '@/api/types'

/** The account whose photo the user chose for a person: the newest choice, or none for automatic. */
export function chosenPhoto(identities: readonly Identity[]): Identity | undefined {
  return identities
    .filter((i) => i.photo_at)
    .reduce<Identity | undefined>(
      (a, b) => (a && (a.photo_at ?? 0) >= (b.photo_at ?? 0) ? a : b),
      undefined,
    )
}

type People = Readonly<Record<string, Contact>>

/** With the last network only: the setting seldom changes, the contacts do all the time. */
let last: { network: NetworkID; contacts: People; result: People } | undefined
let made = new WeakMap<Contact, Contact>()

function withPhoto(c: Contact, network: NetworkID): Contact {
  if (c.identities.length < 2 || chosenPhoto(c.identities)) return c
  const url = c.identities.find((i) => i.network === network && i.avatar_url)?.avatar_url
  return !url || url === c.avatar_url ? c : { ...c, avatar_url: url }
}

/**
 * The contacts with the photo of the network from Settings, for who has one there. A choice for one
 * person goes above it. The same contacts give the same objects, so that lists do not render again.
 */
export function withPhotos(contacts: People, network: NetworkID = 'auto'): People {
  if (network === 'auto') return contacts
  if (last?.network === network && last.contacts === contacts) return last.result
  if (last?.network !== network) made = new WeakMap()
  const result: Record<string, Contact> = {}
  for (const id in contacts) {
    const contact = contacts[id] as Contact
    let shown = made.get(contact)
    if (!shown) made.set(contact, (shown = withPhoto(contact, network)))
    result[id] = shown
  }
  last = { network, contacts, result }
  return result
}
