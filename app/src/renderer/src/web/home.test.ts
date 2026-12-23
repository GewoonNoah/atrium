import { describe, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({ useStore: { getState: () => ({}) } }))
vi.mock('./account', () => ({ computers: vi.fn() }))
vi.mock('./runtime', () => ({ sessionEnded: vi.fn() }))
vi.mock('./tunnel', () => ({ Tunnel: class {} }))
const { best, isForHome } = await import('./home')

describe('where mail comes from', () => {
  it('only takes mail and the window to the computer', () => {
    for (const path of [
      '/v1/mail/mailboxes',
      '/v1/mail/messages?q=a',
      '/v1/web',
      '/v1/web/window/ai',
    ])
      expect(isForHome(path), path).toBe(true)
    for (const path of ['/v1/chats', '/v1/media/a', '/v1/webhost/poll', '/v1/search?q=/v1/mail/'])
      expect(isForHome(path), path).toBe(false)
  })
  it('takes the computer that shows mail', () => {
    const at = (id: string, mail: 'here' | 'off' | 'old' | 'away') => ({ id, mail })
    expect(best([at('a', 'away'), at('b', 'off'), at('c', 'here'), at('d', 'here')])?.id).toBe('c')
    expect(best([at('a', 'away'), at('b', 'old'), at('c', 'off')])?.id).toBe('c')
    expect(best([])).toBeNull()
  })
})
