import { describe, expect, it, vi } from 'vitest'
import { capabilities, message } from '@/testing/fixtures'
import { allows } from './messageActions'

// The store reads the address of the window, which a test does not have.
vi.mock('@/store', () => ({ useStore: {} }))

const me = { id: 'me', name: 'You', is_me: true }
const them = { id: 't', name: 'Tom', is_me: false }

describe('what can be done to a message', () => {
  it('edits and deletes only your own', () => {
    for (const action of ['edit', 'delete'] as const) {
      const text = { text: 'hi', status: 'sent' } as const
      expect(allows(message('1', { ...text, sender: me }), action, capabilities)).toBe(true)
      expect(allows(message('1', { ...text, sender: them }), action, capabilities)).toBe(false)
    }
  })

  it('follows the network', () => {
    const m = message('1', { status: 'sent' })
    expect(allows(m, 'react', capabilities)).toBe(true)
    expect(allows(m, 'react', { ...capabilities, react: false })).toBe(false)
    expect(allows(m, 'react', undefined)).toBe(false)
  })

  it('knows when it is too late to change a message', () => {
    const at = (ago: number) =>
      message('1', { text: 'hi', status: 'sent', sender: me, timestamp: Date.now() - ago * 1000 })
    const caps = { ...capabilities, edit_seconds: 900, delete_seconds: 3600 }
    expect(allows(at(600), 'edit', caps)).toBe(true)
    expect(allows(at(1000), 'edit', caps)).toBe(false)
    expect(allows(at(1000), 'delete', caps)).toBe(true)
    expect(allows(at(4000), 'delete', caps)).toBe(false)
    expect(allows(at(1e6), 'edit', capabilities)).toBe(true)
  })

  it('does nothing to a message that is not sent or was deleted', () => {
    expect(allows(message('1', { status: 'failed' }), 'bookmark', capabilities)).toBe(false)
    expect(allows(message('1', { deleted: true }), 'bookmark', capabilities)).toBe(false)
  })
})
