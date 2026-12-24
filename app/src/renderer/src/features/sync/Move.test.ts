import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('location', { search: '' })
const { moveLine } = await import('./Move')

const move = {
  networks: ['whatsapp', 'telegram'],
  to: 'Cloud',
  copied: 0,
  sent: 0,
  total: 0,
  files: 0,
  moved: [],
}

describe('moveLine', () => {
  it('tells how much was sent, and never more than there is', () => {
    const { title, hint, percent } = moveLine({
      ...move,
      state: 'sending',
      copied: 100,
      sent: 999,
      total: 1000,
    })
    expect(title).toBe('Moving WhatsApp, Telegram')
    expect(percent).toBe(99)
    expect(hint).toContain('99% sent (999 B of 1000 B)')
  })
  it('tells how much is copied while the size is not known', () => {
    const { hint, percent } = moveLine({ ...move, state: 'sending', copied: 34 })
    expect(percent).toBe(34)
    expect(hint).toContain('34% of the chats copied')
  })
  it('says why the accounts stay off without an answer', () => {
    const { title, hint } = moveLine({ ...move, state: 'waiting' })
    expect(title).toBe('Waiting for Cloud')
    expect(hint).toContain('WhatsApp, Telegram stays off here')
  })
})
