import { describe, expect, it } from 'vitest'
import type { Account } from '@/api/types'
import { accountStatusText, healthLines } from './health'
import { allMovedTo, findPlace, movedTo } from './moved'

const account = (more: Partial<Account>): Account =>
  ({ id: 'a', network: 'whatsapp', state: 'unknown', ...more }) as Account

describe('accounts that moved', () => {
  const state_message =
    'This account works in “Atrium in the cloud” now. The chats here are from before it moved.'
  const moved = (id: string, network: string): Account =>
    account({ id, network, state: 'logged_out', state_message })
  const all = [moved('a', 'whatsapp'), moved('b', 'whatsapp'), moved('c', 'instagram')]

  it('share one line that says where they are, without signing in', () => {
    const lines = healthLines(all, {}, 0)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ place: 'Atrium in the cloud', reconnect: false })
    expect(lines[0]!.text).toMatch(/^Now in “Atrium in the cloud”: WhatsApp.*Instagram$/)
  })

  it('are not mixed up with an account that was signed out', () => {
    const out = account({ id: 'd', state: 'logged_out' })
    expect(healthLines([...all, out], {}, 0)[0]).toMatchObject({ accountId: 'd', reconnect: true })
    expect(allMovedTo(all)).toBe('Atrium in the cloud')
    expect(allMovedTo([...all, out])).toBeUndefined()
    expect(allMovedTo([])).toBeUndefined()
    expect(movedTo({ ...all[0]!, state: 'connected' })).toBeUndefined()
  })

  it('go to the one place with that name', () => {
    expect(findPlace([{ name: 'A' }, { name: 'B' }], 'B')).toEqual({ name: 'B' })
    expect(findPlace([{ name: 'B' }, { name: 'B' }], 'B')).toBeNull()
  })
})

describe('an account in an unknown state', () => {
  it('says what is wrong when that is known', () => {
    const a = account({ state_message: 'Could not connect to WhatsApp.' })
    expect(healthLines([a], {}, 0)[0]).toMatchObject({
      text: 'Could not connect to WhatsApp.',
      reason: true,
      reconnect: true,
    })
    expect(accountStatusText(a, 'WhatsApp', 0)).toBe('WhatsApp disconnected')
  })

  it('says that it is unknown otherwise', () => {
    expect(healthLines([account({})], {}, 0)[0]).toMatchObject({
      text: 'WhatsApp status unknown',
      reason: false,
    })
  })
})
