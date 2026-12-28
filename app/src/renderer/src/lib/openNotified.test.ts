import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { box, chat } = vi.hoisted(() => ({
  box: { state: {} as Record<string, unknown>, listeners: new Set<(s: unknown) => void>() },
  chat: vi.fn(),
}))
vi.mock('@/api/session', () => ({ getClient: () => ({ chat }) }))
vi.mock('@/store', () => ({
  useStore: {
    getState: () => box.state,
    subscribe: (listener: (s: unknown) => void) => {
      box.listeners.add(listener)
      return () => box.listeners.delete(listener)
    },
  },
}))
const { openNotifiedChat } = await import('./openNotified')

const set = (patch: object): void => {
  Object.assign(box.state, patch)
  for (const listener of [...box.listeners]) listener(box.state)
}
const openChat = vi.fn()
const showToast = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  box.listeners.clear()
  chat.mockImplementation((id: string) => Promise.resolve({ id }))
  box.state = {
    chats: { here: { id: 'here' } },
    activeKey: null,
    loaded: true,
    copied: null,
    openChat,
    showToast,
    adoptChats: (list: { id: string }[]) =>
      set({
        chats: {
          ...(box.state.chats as object),
          ...Object.fromEntries(list.map((c) => [c.id, c])),
        },
      }),
  }
})
afterEach(() => vi.useRealTimers())

describe('the chat of a notification', () => {
  it('opens at once when it is there', () => {
    openNotifiedChat('here')
    expect(openChat).toHaveBeenCalledExactlyOnceWith('here')
    expect(chat).not.toHaveBeenCalled()
  })

  it('is fetched when the window does not have it', async () => {
    openNotifiedChat('archived')
    await vi.advanceTimersByTimeAsync(0)
    expect(openChat).toHaveBeenCalledExactlyOnceWith('archived')
    expect(box.listeners.size).toBe(0)
  })

  it('waits for the chats at the start', () => {
    set({ loaded: false, chats: {} })
    openNotifiedChat('here')
    expect(chat).not.toHaveBeenCalled()
    set({ loaded: true, chats: { here: { id: 'here' } } })
    expect(openChat).toHaveBeenCalledExactlyOnceWith('here')
    expect(chat).not.toHaveBeenCalled()
  })

  it('still opens when it comes in after asking for it failed', async () => {
    chat.mockRejectedValue(new Error('offline'))
    openNotifiedChat('new')
    await vi.advanceTimersByTimeAsync(5_000)
    set({ chats: { new: { id: 'new' } } })
    expect(openChat).toHaveBeenCalledExactlyOnceWith('new')
  })

  it('says so when it never comes', async () => {
    chat.mockRejectedValue(new Error('gone'))
    openNotifiedChat('gone')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(box.listeners.size).toBe(0)
  })

  it('leaves somebody alone who went to another chat, or pressed another notification', () => {
    set({ loaded: false, chats: {} })
    openNotifiedChat('first')
    openNotifiedChat('second')
    set({ chats: { first: {}, second: {} } })
    expect(openChat).toHaveBeenCalledExactlyOnceWith('second')
    openNotifiedChat('third')
    set({ activeKey: 'other' })
    set({ chats: { third: {} } })
    expect(openChat).toHaveBeenCalledTimes(1)
  })
})
