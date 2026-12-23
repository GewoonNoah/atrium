import { describe, expect, it } from 'vitest'
import type { Account } from '@/api/types'
import { accountStatusText, healthLines } from './health'

const account = (more: Partial<Account>): Account =>
  ({ id: 'a', network: 'whatsapp', state: 'unknown', ...more }) as Account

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
