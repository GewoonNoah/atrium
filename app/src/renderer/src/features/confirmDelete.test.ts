import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from '@/api/types'
import type { Conversation } from '@/lib/merge'

vi.stubGlobal('location', { search: '' })
const deleteChat = vi.fn(() => Promise.resolve())
const removeChatHere = vi.fn(() => Promise.resolve())
vi.mock('@/api/session', async (original) => ({
  ...(await original<object>()),
  getClient: () => ({ deleteChat, removeChatHere }),
}))
const { ApiError } = await import('@/api/client')
const { useStore } = await import('@/store')
const { confirmDelete } = await import('./chatActions')

const chat = (id: string, delete_chat: boolean, delete_for_both = false): Chat =>
  ({ id, capabilities: { delete_chat, delete_for_both } }) as Chat
const showToast = vi.fn()

function open(...chats: Chat[]) {
  confirmDelete({ key: 'k', kind: 'dm', title: 'Bob', chats } as unknown as Conversation)
  const dialog = useStore.getState().dialog
  if (dialog?.type !== 'confirm') throw new Error('no question')
  return dialog
}

describe('confirmDelete', () => {
  beforeEach(() => useStore.setState({ showToast }))
  afterEach(() => vi.clearAllMocks())

  it('only touches Atrium unless the person picks more', async () => {
    const dialog = open(chat('a', true, true))
    expect(dialog.choices?.map((x) => [x.id, !!x.also])).toEqual([
      ['here', false],
      ['everywhere', true],
    ])
    await dialog.run(false, 'here')
    expect(removeChatHere).toHaveBeenCalledWith('a')
    expect(deleteChat).not.toHaveBeenCalled()
  })

  it('deletes everywhere where the network can, and here for the rest', async () => {
    await open(chat('a', true), chat('b', false)).run(true, 'everywhere')
    expect(deleteChat.mock.calls).toEqual([['a', false]])
    expect(removeChatHere.mock.calls).toEqual([['b']])
  })

  it('has no choice on a network that cannot delete', async () => {
    const dialog = open(chat('a', false))
    expect(dialog.choices).toBeUndefined()
    await dialog.run()
    expect(removeChatHere).toHaveBeenCalledWith('a')
  })

  it('never deletes on the network because an older core cannot do it here', async () => {
    removeChatHere.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Not found'))
    await open(chat('a', true)).run(false, 'here')
    expect(deleteChat).not.toHaveBeenCalled()
    expect(showToast.mock.calls[0]?.[0]).toMatch(/^Update Atrium/)
  })
})
