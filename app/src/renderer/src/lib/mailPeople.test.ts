import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Contact } from '@/api/types'
import { contactsOf, emailsOf, faceOf, isLinked, linkPerson, sameNameContacts } from './mailPeople'

let stored: string | null = null
vi.stubGlobal('localStorage', {
  getItem: () => stored,
  setItem: (_: string, v: string) => (stored = v),
})
beforeEach(() => (stored = null))

const contact = (id: string, display_name: string, handle = '+31 6'): Contact => ({
  id,
  display_name,
  identities: [{ account_id: 'a', network: 'whatsapp', remote_id: id, name: display_name, handle }],
})
const list = [contact('1', 'Noor Visser', 'Noor@Example.com'), contact('2', 'Sanne Verhoef')]

const ids = (found: Contact[]) => found.map((c) => c.id)

it('finds a contact by an address that a network knows', () => {
  expect(ids(contactsOf('noor@example.com', list))).toEqual(['1'])
  expect(contactsOf('sanne@example.com', list)).toEqual([])
})

it('only offers people with the same full name, and remembers every yes', () => {
  const more = [...list, contact('3', 'Sanne Verhoef')]
  expect(ids(sameNameContacts('sanne verhoef', more))).toEqual(['2', '3'])
  expect(sameNameContacts('Sanne', more)).toEqual([])
  linkPerson('Sanne@example.com', '2')
  linkPerson('sanne@example.com', '3')
  expect(isLinked('sanne@example.com')).toBe(true)
  expect(ids(contactsOf('sanne@example.com', more))).toEqual(['2', '3'])
  linkPerson('sanne@example.com', null)
  expect(contactsOf('sanne@example.com', more)).toEqual([])
})

it('gives the addresses of a contact, each once', () => {
  expect(emailsOf(list[0]!)).toEqual(['noor@example.com'])
  linkPerson('noor@example.com', '1')
  linkPerson('Noor@studio.example', '1')
  expect(emailsOf(list[0]!)).toEqual(['noor@example.com', 'noor@studio.example'])
  expect(emailsOf(list[1]!)).toEqual([])
})

it('finds somebody who has their company in their name', () => {
  expect(ids(sameNameContacts('Sanne Verhoef | Halden', list))).toEqual(['2'])
})

describe('the face of a sender', () => {
  const photo = (c: Contact, network = 'whatsapp'): Contact => ({
    ...c,
    avatar_url: `/photo/${c.id}`,
    identities: c.identities.map((i) => ({ ...i, network })),
  })
  const index = (...all: Contact[]) => Object.fromEntries(all.map((c) => [c.id, c]))
  const boxes = [{ email: 'me@halden.example', logo: 'data:logo' }, { email: 'me@gmail.com' }]
  const sanne = photo(contact('2', 'Sanne Verhoef'))
  const mail = (email: string) => ({ name: 'Sanne Verhoef | Halden', email })

  it('is the logo of an own mailbox, or the photo of who has the address', () => {
    const contacts = index(photo(contact('1', 'Noor Visser', 'Noor@Example.com')), sanne)
    expect(faceOf({ email: 'Me@halden.example' }, contacts, boxes)).toBe('data:logo')
    expect(faceOf({ email: 'noor@example.com' }, contacts, boxes)).toBe('/photo/1')
    linkPerson('sanne@else.example', '2')
    expect(faceOf(mail('sanne@else.example'), contacts, boxes)).toBe('/photo/2')
  })

  it('goes by the name only for a colleague', () => {
    const contacts = index(sanne)
    expect(faceOf(mail('sanne@halden.example'), contacts, boxes)).toBe('/photo/2')
    for (const email of ['sanne@evil.example', 'sanne@gmail.com', 'sanne@halden.example.org', ''])
      expect(faceOf(mail(email), contacts, boxes)).toBeUndefined()
  })

  it('takes one name on two networks for one person, and twice on one network for two', () => {
    const other = contact('3', 'sanne verhoef')
    const face = (c: Contact) => faceOf(mail('s@halden.example'), index(sanne, c), boxes)
    expect(face(photo(other, 'linkedin'))).toBe('/photo/2')
    expect(face(photo(other))).toBeUndefined()
  })
})

it('reads nothing from damaged storage', () => {
  stored = '{"a@b.c":"1"'
  expect(contactsOf('a@b.c', list)).toEqual([])
})
