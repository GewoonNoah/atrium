import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('location', { search: '' })
const { moveLine } = await import('./Move')

const move = {
  networks: ['whatsapp', 'telegram'],
  to: 'Cloud',
  sent: 0,
  total: 0,
  files: 0,
  moved: [],
}

describe('moveLine', () => {
  it('tells how much was sent, and never more than there is', () => {
    const { title, hint } = moveLine({ ...move, state: 'sending', sent: 999, total: 1000 })
    expect(title).toBe('Moving WhatsApp, Telegram')
    expect(hint).toMatch(/^99% sent/)
  })
  it('has no percentage while the size is not known', () => {
    expect(moveLine({ ...move, state: 'sending' }).hint).toMatch(/^Copying/)
  })
  it('says why the accounts stay off without an answer', () => {
    const { title, hint } = moveLine({ ...move, state: 'waiting' })
    expect(title).toBe('Waiting for Cloud')
    expect(hint).toContain('WhatsApp, Telegram stays off here')
  })
})
