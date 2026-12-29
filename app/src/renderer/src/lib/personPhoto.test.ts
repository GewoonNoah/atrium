import { expect, it } from 'vitest'
import type { Contact } from '@/api/types'
import { contact } from '@/testing/fixtures'
import { withPhotos } from './personPhoto'

const person = (
  id: string,
  photos: Record<string, string | undefined>,
  chosen?: string,
): Contact => ({
  ...contact(id),
  avatar_url: '/first',
  identities: Object.entries(photos).map(([network, avatar_url]) => ({
    account_id: network,
    network,
    remote_id: id,
    name: id,
    avatar_url,
    photo_at: network === chosen ? 1 : undefined,
  })),
})

it('takes the photo of the network from Settings, unless there is none or another was chosen', () => {
  const contacts = {
    both: person('both', { instagram: '/first', whatsapp: '/wa' }),
    none: person('none', { instagram: '/first', whatsapp: undefined }),
    chosen: person('chosen', { instagram: '/first', whatsapp: '/wa' }, 'instagram'),
    single: person('single', { instagram: '/first' }),
  }
  expect(withPhotos(contacts, 'auto')).toBe(contacts)
  const shown = withPhotos(contacts, 'whatsapp')
  expect(Object.values(shown).map((c) => c.avatar_url)).toEqual([
    '/wa',
    '/first',
    '/first',
    '/first',
  ])
  expect(contacts.both.avatar_url).toBe('/first')
  expect(shown.none).toBe(contacts.none)

  // Another contact that changes leaves the others the same objects.
  const next = withPhotos(
    { ...contacts, none: { ...contacts.none, display_name: 'New' } },
    'whatsapp',
  )
  expect(next.both).toBe(shown.both)
  expect(next.none?.display_name).toBe('New')
  expect(withPhotos(contacts, 'instagram').both?.avatar_url).toBe('/first')
})
