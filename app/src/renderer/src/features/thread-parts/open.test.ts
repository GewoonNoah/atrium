import { describe, expect, it, vi } from 'vitest'
import type { Attachment, Message } from '@/api/types'
import { openInViewer } from './open'

const state = vi.hoisted(() => ({
  messages: {} as Record<string, unknown[]>,
  past: null as { messages: unknown[] } | null,
  setLightbox: vi.fn(),
}))
vi.mock('@/store', () => ({ useStore: { getState: () => state } }))

const photo = (id: string): Attachment => ({
  id,
  kind: 'image',
  mime: 'image/jpeg',
  name: '',
  url: `/v1/media/${id}`,
})
const message = (id: string, chat_id = 'c'): Message =>
  ({ id, chat_id, attachments: [photo(id)] }) as unknown as Message

describe('opening a photo', () => {
  it('browses the old messages after a jump far back, of this chat only', () => {
    state.messages = { c: [message('new')] }
    state.past = { messages: [message('old-1'), message('other', 'd'), message('old-2')] }
    const pressed = state.past.messages[0] as Message
    openInViewer(pressed, pressed.attachments[0] as Attachment)
    const { items, index } = state.setLightbox.mock.lastCall?.[0] as {
      items: { message: Message }[]
      index: number
    }
    expect(items.map((i) => i.message.id).sort()).toEqual(['old-1', 'old-2'])
    expect(items[index]?.message.id).toBe('old-1')
  })
})
