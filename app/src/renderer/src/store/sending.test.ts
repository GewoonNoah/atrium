import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setClient } from '@/api/session'
import type { AtriumClient } from '@/api/client'
import type { Message } from '@/api/types'
import type * as files from '@/lib/files'
import { imageSize } from '@/lib/files'
import { defaultPrefs } from '@/lib/prefs'
import { chat, message } from '@/testing/fixtures'
import { createSendingActions } from './sending'
import type { Get, Set } from './slice'
import type { AppState } from './types'

vi.mock('@/lib/files', async (original) => ({
  ...(await original<typeof files>()),
  imageSize: vi.fn(async () => null),
}))

type Fake = Record<string, ReturnType<typeof vi.fn>>

let state: AppState
let client: Fake
let actions: ReturnType<typeof createSendingActions>

function setup(undoSend = 0): void {
  state = {
    chats: { c1: chat('c1'), g1: chat('g1', { kind: 'group' }) },
    contacts: {},
    messages: {},
    held: {},
    drafts: {},
    editing: null,
    prefs: { ...defaultPrefs, undoSend },
    showToast: vi.fn(),
    setDraft: vi.fn((key: string, text: string) => {
      state.drafts = { ...state.drafts, [key]: { text, at: 1 } }
    }),
  } as unknown as AppState
  const set: Set = (partial) => {
    const next = typeof partial === 'function' ? partial(state) : partial
    state = { ...state, ...next }
  }
  const get: Get = () => state
  actions = createSendingActions(set, get)
}

const served = (txn: string | undefined, patch: Partial<Message> = {}): Message =>
  message('srv-1', { status: 'sent', client_txn_id: txn, ...patch })

const mine = { id: 'me', name: 'You', is_me: true }
const list = (chatId = 'c1'): Message[] => state.messages[chatId] ?? []
const toasts = (): string[] =>
  (state.showToast as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string)

beforeEach(() => {
  client = {
    sendMessage: vi.fn(async (_c: string, body: { client_txn_id: string; text?: string }) =>
      served(body.client_txn_id, { text: body.text ?? '', sender: mine }),
    ),
    sendFile: vi.fn(),
    sendPoll: vi.fn(),
    sendLocation: vi.fn(),
    sendContacts: vi.fn(),
    forward: vi.fn(),
    vote: vi.fn(),
    bookmark: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
    message: vi.fn(),
    react: vi.fn(),
    unreact: vi.fn(),
    setTyping: vi.fn(async () => undefined),
    prepare: vi.fn(async () => undefined),
    retry: vi.fn(),
    setViewing: vi.fn(async () => undefined),
  }
  setClient(client as unknown as AtriumClient)
  setup()
})

afterEach(() => {
  actions.flushHeld()
  vi.useRealTimers()
})

describe('sendText', () => {
  it('shows the message at once and swaps it for the real one', async () => {
    let finish: (m: Message) => void = () => undefined
    client.sendMessage?.mockImplementationOnce(
      (_c: string, body: { client_txn_id: string }) =>
        new Promise<Message>((resolve) => {
          finish = () => resolve(served(body.client_txn_id, { text: 'hi', sender: mine }))
        }),
    )
    const sending = actions.sendText('c1', '  hi  ')
    await Promise.resolve()
    expect(list()).toHaveLength(1)
    expect(list()[0]).toMatchObject({ status: 'pending', text: 'hi', sender: { is_me: true } })
    finish(served(undefined))
    await sending
    expect(list()).toHaveLength(1)
    expect(list()[0]).toMatchObject({ id: 'srv-1', status: 'sent' })
    expect(client.sendMessage).toHaveBeenCalledWith('c1', expect.objectContaining({ text: 'hi' }))
  })

  it('ignores empty text and unknown chats', async () => {
    await actions.sendText('c1', '   \n ')
    await actions.sendText('nope', 'hello')
    expect(client.sendMessage).not.toHaveBeenCalled()
    expect(state.messages).toEqual({})
  })

  it('keeps the quoted message and thread on the pending bubble and in the request', async () => {
    state.messages = {
      c1: [message('q1', { text: 'original', sender: { id: 'u', name: 'Sanne', is_me: false } })],
    }
    await actions.sendText('c1', 'answer', { reply_to: 'q1', thread_root: 'q1' })
    const body = client.sendMessage?.mock.calls[0]?.[1] as Record<string, unknown>
    expect(body).toMatchObject({ reply_to: 'q1', thread_root: 'q1', text: 'answer' })
    expect(typeof body.client_txn_id).toBe('string')
  })

  it('sends two messages with different transaction ids', async () => {
    await actions.sendText('c1', 'one')
    await actions.sendText('c1', 'two')
    const ids = client.sendMessage?.mock.calls.map(
      (c) => (c[1] as { client_txn_id: string }).client_txn_id,
    )
    expect(new Set(ids).size).toBe(2)
  })
})

describe('failure and retry', () => {
  it('marks the message failed with the reason, and keeps it in the list', async () => {
    client.sendMessage?.mockRejectedValueOnce(new Error('Not connected'))
    await actions.sendText('c1', 'hello')
    expect(list()).toHaveLength(1)
    expect(list()[0]).toMatchObject({ status: 'failed', error: 'Not connected', text: 'hello' })
  })

  it('uses a plain reason for something that is not an Error', async () => {
    client.sendMessage?.mockRejectedValueOnce('boom')
    await actions.sendText('c1', 'hello')
    expect(list()[0]?.error).toBe('Could not send')
  })

  it('retry sends again with the same transaction id and replaces the failed row', async () => {
    client.sendMessage?.mockRejectedValueOnce(new Error('offline'))
    await actions.sendText('c1', 'hello', { reply_to: undefined })
    const failed = list()[0] as Message
    await actions.retrySend(failed)
    expect(client.sendMessage).toHaveBeenCalledTimes(2)
    const [first, second] =
      client.sendMessage?.mock.calls.map((c) => c[1] as { client_txn_id: string }) ?? []
    expect(second?.client_txn_id).toBe(first?.client_txn_id)
    expect(list()).toHaveLength(1)
    expect(list()[0]).toMatchObject({ id: 'srv-1', status: 'sent' })
  })

  it('news that it failed is not undone by the slower answer to the request', async () => {
    client.sendMessage?.mockImplementationOnce(async (_c: string, b: { client_txn_id: string }) => {
      const m = served(b.client_txn_id, { status: 'failed', error: 'Signed out' })
      state.messages = { c1: [m] }
      return { ...m, status: 'pending', error: undefined }
    })
    await actions.sendText('c1', 'hello')
    expect(list()[0]).toMatchObject({ status: 'failed', error: 'Signed out' })
  })

  it('a second failure keeps it failed and retryable', async () => {
    client.sendMessage?.mockRejectedValue(new Error('offline'))
    await actions.sendText('c1', 'hello')
    await actions.retrySend(list()[0] as Message)
    expect(list()[0]).toMatchObject({ status: 'failed', error: 'offline' })
    client.sendMessage?.mockImplementation(async (_c: string, body: { client_txn_id: string }) =>
      served(body.client_txn_id),
    )
    await actions.retrySend(list()[0] as Message)
    expect(list()[0]?.status).toBe('sent')
  })

  it('retry of a message the store no longer has an attempt for rebuilds it from the text', async () => {
    const orphan = message('pending:x', {
      client_txn_id: 'orphan',
      status: 'failed',
      text: 'again',
      reply_to: { id: 'q', sender_name: 'S', text: 't' },
    })
    state.messages = { c1: [orphan] }
    await actions.retrySend(orphan)
    expect(client.sendMessage).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ text: 'again', reply_to: 'q', client_txn_id: 'orphan' }),
    )
  })

  it('retry of a message that never reached the core and has no transaction id does nothing', async () => {
    await actions.retrySend(message('pending:1', { client_txn_id: undefined, status: 'failed' }))
    expect(client.sendMessage).not.toHaveBeenCalled()
    expect(client.retry).not.toHaveBeenCalled()
  })

  it('retry of a message the core has asks the core, whatever kind it is', async () => {
    const failed = message('srv-9', { kind: 'media', status: 'failed', error: 'gone', text: '' })
    state.messages = { c1: [failed] }
    let answer: (m: Message) => void = () => undefined
    client.retry?.mockReturnValueOnce(new Promise<Message>((resolve) => (answer = resolve)))
    const retrying = actions.retrySend(failed)
    expect(list()[0]).toMatchObject({ status: 'pending', error: undefined })
    answer({ ...failed, status: 'pending', error: undefined })
    await retrying
    expect(client.retry).toHaveBeenCalledWith('srv-9')
    expect(client.sendMessage).not.toHaveBeenCalled()
    expect(list()).toHaveLength(1)

    client.retry?.mockRejectedValueOnce(new Error('offline'))
    await actions.retrySend(failed)
    expect(list()[0]).toMatchObject({ status: 'failed', error: 'offline' })
  })

  it('a failed file is sent again with the same file', async () => {
    const file = new File(['abc'], 'a.txt', { type: 'text/plain' })
    client.sendFile?.mockRejectedValueOnce(new Error('too big'))
    await actions.sendFile('c1', file, 'caption')
    expect(list()[0]).toMatchObject({ status: 'failed', kind: 'media' })
    expect(list()[0]?.attachments[0]).toMatchObject({ kind: 'file', name: 'a.txt', size: 3 })
    client.sendFile?.mockImplementationOnce(
      async (_c: string, _f: File, _t: string, o: { client_txn_id: string }) =>
        served(o.client_txn_id, { kind: 'media' }),
    )
    await actions.retrySend(list()[0] as Message)
    expect(client.sendFile).toHaveBeenCalledTimes(2)
    expect(client.sendFile?.mock.calls[1]?.[1]).toBe(file)
    expect(list()[0]?.status).toBe('sent')
  })
})

describe('hold and undo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setup(5)
  })

  it('holds the message for the undo time, then sends it', async () => {
    const sending = actions.sendText('c1', 'hello')
    await vi.advanceTimersByTimeAsync(0)
    const txn = Object.keys(state.held)[0] as string
    expect(txn).toBeDefined()
    expect(state.held[txn]).toBe(Date.now() + 5000)
    expect(list()[0]?.status).toBe('pending')
    await vi.advanceTimersByTimeAsync(4999)
    expect(client.sendMessage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await sending
    expect(client.sendMessage).toHaveBeenCalledTimes(1)
    expect(state.held).toEqual({})
    expect(list()[0]?.status).toBe('sent')
  })

  it('undo takes the message back, never sends it and puts the text in the composer', async () => {
    void actions.sendText('c1', 'oops')
    await vi.advanceTimersByTimeAsync(1000)
    expect(actions.undoSend()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(client.sendMessage).not.toHaveBeenCalled()
    expect(list()).toEqual([])
    expect(state.held).toEqual({})
    expect(state.setDraft).toHaveBeenCalledWith('chat:c1', 'oops')
  })

  it('undo does not overwrite a draft the user has typed since', async () => {
    state.drafts = { 'chat:c1': { text: 'newer', at: 1 } }
    void actions.sendText('c1', 'oops')
    await vi.advanceTimersByTimeAsync(0)
    actions.undoSend()
    expect(state.setDraft).not.toHaveBeenCalled()
    expect(state.drafts['chat:c1']?.text).toBe('newer')
  })

  it('undo with nothing held is false, and so is undoing the same message twice', async () => {
    expect(actions.undoSend()).toBe(false)
    void actions.sendText('c1', 'x')
    await vi.advanceTimersByTimeAsync(0)
    const txn = Object.keys(state.held)[0]
    expect(actions.undoSend(txn)).toBe(true)
    expect(actions.undoSend(txn)).toBe(false)
  })

  it('undo after the message went out is too late', async () => {
    const sending = actions.sendText('c1', 'x')
    await vi.advanceTimersByTimeAsync(5000)
    await sending
    expect(actions.undoSend()).toBe(false)
    expect(list()).toHaveLength(1)
  })

  it('undo takes back the latest of several held messages by default', async () => {
    void actions.sendText('c1', 'first')
    void actions.sendText('c1', 'second')
    await vi.advanceTimersByTimeAsync(0)
    actions.undoSend()
    await vi.advanceTimersByTimeAsync(5000)
    expect(list().map((m) => m.text)).toEqual(['first'])
    expect(client.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('flushHeld sends everything right away', async () => {
    const a = actions.sendText('c1', 'a')
    const b = actions.sendText('g1', 'b')
    await vi.advanceTimersByTimeAsync(0)
    actions.flushHeld()
    await Promise.all([a, b])
    expect(client.sendMessage).toHaveBeenCalledTimes(2)
    expect(state.held).toEqual({})
  })
})

describe('other sends', () => {
  it('a sticker goes out as media_id with the sticker flag', async () => {
    const sticker = {
      id: 'st1',
      kind: 'sticker',
      mime: 'image/webp',
      name: 's',
      url: '/v1/media/st1',
    } as const
    await actions.sendSticker('c1', sticker)
    expect(client.sendMessage).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ media_id: 'st1', sticker: true }),
    )
  })

  it('a poll shows its options at once and is sent with the question', async () => {
    const c1 = state.chats.c1!
    state.chats.c1 = { ...c1, capabilities: { ...c1.capabilities, polls: true } }
    client.sendPoll?.mockRejectedValueOnce(new Error('no polls'))
    await actions.sendPoll('c1', { question: 'Lunch?', options: ['Yes', 'No'], multiple: false })
    expect(list()[0]?.poll).toMatchObject({ question: 'Lunch?', max_choices: 1, closed: false })
    expect(list()[0]?.poll?.options.map((o) => o.text)).toEqual(['Yes', 'No'])
    expect(list()[0]?.status).toBe('failed')
  })

  it('a poll on a network without polls shows as a numbered list', async () => {
    const c1 = state.chats.c1!
    state.chats.c1 = { ...c1, capabilities: { ...c1.capabilities, polls: false } }
    client.sendPoll?.mockRejectedValueOnce(new Error('offline'))
    await actions.sendPoll('c1', { question: 'Lunch?', options: ['Yes', 'No'], multiple: false })
    expect(list()[0]?.poll).toBeUndefined()
    expect(list()[0]?.text).toBe('📊 Lunch?\n1. Yes\n2. No')
  })

  it('a location is sent with its coordinates', async () => {
    client.sendLocation?.mockResolvedValueOnce(served(undefined, { location: { lat: 1, lng: 2 } }))
    await actions.sendLocation('c1', { lat: 1, lng: 2 })
    expect(client.sendLocation).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({ lat: 1, lng: 2 }),
    )
  })

  it('contacts show as cards, or as text on a network without them', async () => {
    const nina = { name: 'Nina', phones: [{ number: '+31655500188' }] }
    const c1 = state.chats.c1!
    client.sendContacts?.mockRejectedValue(new Error('offline'))
    state.chats.c1 = { ...c1, capabilities: { ...c1.capabilities, contacts: true } }
    await actions.sendContacts('c1', [nina])
    expect(client.sendContacts).toHaveBeenCalledWith('c1', [nina], expect.any(String))
    expect(list()[0]).toMatchObject({ kind: 'contact', contacts: [nina], status: 'failed' })

    state.chats.c1 = { ...c1, capabilities: { ...c1.capabilities, contacts: false } }
    await actions.sendContacts('c1', [nina])
    // Both can have the same time, so their order says nothing.
    expect(list().find((m) => m.kind === 'text')?.text).toBe('Nina\n+31655500188')
  })

  it('unknown chats are ignored by every sender', async () => {
    await actions.sendSticker('x', { id: 's', kind: 'sticker', mime: '', name: '', url: '' })
    await actions.sendPoll('x', { question: '?', options: [], multiple: false })
    await actions.sendLocation('x', { lat: 0, lng: 0 })
    await actions.sendContacts('x', [{ name: 'Nina', phones: [{ number: '+31655500188' }] }])
    await actions.sendFile('x', new File([], 'a'))
    expect(state.messages).toEqual({})
  })
})

describe('photos and order', () => {
  const photo = (name = 'p.jpg'): File => new File(['x'], name, { type: 'image/jpeg' })

  it('shows a photo at once and sends it with its size once that is read', async () => {
    let measured: (size: { width: number; height: number }) => void = () => undefined
    vi.mocked(imageSize).mockImplementationOnce(
      () => new Promise((resolve) => (measured = resolve)),
    )
    client.sendFile?.mockImplementation(
      async (_c: string, _f: File, _t: string, o: { client_txn_id: string }) =>
        served(o.client_txn_id, { kind: 'media' }),
    )
    const sending = actions.sendFile('c1', photo(), 'look')
    await Promise.resolve()
    expect(list()[0]).toMatchObject({ status: 'pending', kind: 'media', text: 'look' })
    expect(client.sendFile).not.toHaveBeenCalled()
    measured({ width: 4000, height: 3000 })
    await sending
    expect(client.sendFile?.mock.calls[0]?.[4]).toMatchObject({ width: 4000, height: 3000 })
  })

  it('keeps a size that was given', async () => {
    client.sendFile?.mockImplementation(
      async (_c: string, _f: File, _t: string, o: { client_txn_id: string }) =>
        served(o.client_txn_id, { kind: 'media' }),
    )
    await actions.sendFile('c1', photo(), '', {}, { width: 512, height: 512 })
    expect(imageSize).not.toHaveBeenCalled()
    expect(client.sendFile?.mock.calls[0]?.[4]).toMatchObject({ width: 512, height: 512 })
  })

  it('sends of one chat leave in the order they were made, other chats do not wait', async () => {
    const order: string[] = []
    let first: () => void = () => undefined
    client.sendFile?.mockImplementationOnce(
      (_c: string, f: File, _t: string, o: { client_txn_id: string }) =>
        new Promise<Message>((resolve) => {
          first = () => resolve(served(o.client_txn_id, { kind: 'media' }))
          order.push(f.name)
        }),
    )
    client.sendFile?.mockImplementation(
      async (_c: string, f: File, _t: string, o: { client_txn_id: string }) => {
        order.push(f.name)
        return served(o.client_txn_id, { kind: 'media' })
      },
    )
    client.sendMessage?.mockImplementation(
      async (c: string, body: { client_txn_id: string; text?: string }) => {
        order.push(`${c}:${body.text}`)
        return served(body.client_txn_id, { text: body.text ?? '' })
      },
    )
    const sends = [
      actions.sendFile('c1', photo('one.jpg')),
      actions.sendFile('c1', photo('two.jpg')),
      actions.sendText('c1', 'and text'),
      actions.sendText('g1', 'elsewhere'),
    ]
    // The other chat went; this one waits for its first photo.
    await vi.waitFor(() => expect([...order].sort()).toEqual(['g1:elsewhere', 'one.jpg']))
    first()
    await Promise.all(sends)
    expect(order.filter((o) => !o.startsWith('g1:'))).toEqual(['one.jpg', 'two.jpg', 'c1:and text'])
  })

  it('a failed send does not stop the ones after it', async () => {
    client.sendMessage?.mockRejectedValueOnce(new Error('offline'))
    await Promise.all([actions.sendText('c1', 'one'), actions.sendText('c1', 'two')])
    const status = Object.fromEntries(list().map((m) => [m.text, m.status]))
    expect(status).toEqual({ one: 'failed', two: 'sent' })
  })
})

describe('forward', () => {
  it('reports success for one and for several chats', async () => {
    client.forward?.mockResolvedValue(served(undefined, { chat_id: 'c1' }))
    await actions.forward(message('m'), ['c1'])
    await actions.forward(message('m'), ['c1', 'g1'])
    expect(toasts()).toEqual(['Forwarded', 'Forwarded to 2 chats'])
  })

  it('still delivers to the chats that worked when one fails', async () => {
    client.forward
      ?.mockResolvedValueOnce(served(undefined, { id: 'ok', chat_id: 'c1' }))
      .mockRejectedValueOnce(new Error('Not allowed'))
    await actions.forward(message('m'), ['c1', 'g1'])
    expect(list('c1').map((m) => m.id)).toEqual(['ok'])
    expect(toasts()).toEqual(['Could not forward to 1: Not allowed'])
  })
})

describe('vote', () => {
  const poll = (me: boolean) => ({
    question: 'Q',
    max_choices: 1,
    total_voters: me ? 1 : 0,
    closed: false,
    options: [
      { id: 'a', text: 'A', votes: me ? 1 : 0, me, voters: [] },
      { id: 'b', text: 'B', votes: 0, me: false, voters: [] },
    ],
  })

  it('counts the vote at once and keeps the answer of the core', async () => {
    const m = message('p', { poll: poll(false) })
    state.messages = { c1: [m] }
    client.vote?.mockResolvedValue({ ...m, poll: poll(true) })
    await actions.vote(m, ['a'])
    expect(list()[0]?.poll?.options[0]).toMatchObject({ votes: 1, me: true })
  })

  it('moves a vote from one option to another', async () => {
    const m = message('p', { poll: poll(true) })
    state.messages = { c1: [m] }
    let during: Message | undefined
    client.vote?.mockImplementation(async () => {
      during = list()[0]
      return m
    })
    await actions.vote(m, ['b'])
    expect(during?.poll?.options.map((o) => o.votes)).toEqual([0, 1])
    expect(during?.poll?.total_voters).toBe(1)
  })

  it('puts the old poll back and tells the user when it fails', async () => {
    const m = message('p', { poll: poll(false) })
    state.messages = { c1: [m] }
    client.vote?.mockRejectedValue(new Error('Poll closed'))
    await actions.vote(m, ['a'])
    expect(list()[0]?.poll).toEqual(m.poll)
    expect(toasts()).toEqual(['Poll closed'])
  })

  it('ignores a message without a poll', async () => {
    await actions.vote(message('x'), ['a'])
    expect(client.vote).not.toHaveBeenCalled()
  })
})

describe('edit, delete, react, bookmark, typing', () => {
  it('edit puts the new message in place and closes the editor', async () => {
    state.editing = message('m1')
    client.editMessage?.mockResolvedValue(message('m1', { text: 'fixed', edited_at: 5 }))
    state.messages = { c1: [message('m1', { text: 'typo' })] }
    await actions.editMessage(message('m1'), 'fixed')
    expect(state.editing).toBeNull()
    expect(list()[0]).toMatchObject({ text: 'fixed', edited_at: 5 })
  })

  it('a failed edit says why', async () => {
    client.editMessage?.mockRejectedValue(new Error('Too old to edit'))
    await actions.editMessage(message('m1'), 'x')
    expect(toasts()).toEqual(['Too old to edit'])
  })

  it('delete empties the message locally after the core agreed, and tells when it fails', async () => {
    const m = message('m1', { reactions: [{ key: '👍', count: 1, me: false, senders: [] }] })
    state.messages = { c1: [m] }
    client.deleteMessage?.mockResolvedValue(undefined)
    client.message?.mockRejectedValueOnce(new Error('offline'))
    await actions.deleteMessage(m)
    expect(list()[0]).toMatchObject({ deleted: true, text: '', reactions: [] })
    client.message?.mockResolvedValueOnce(message('m1', { deleted: true, kept: true, text: '' }))
    await actions.deleteMessage(m)
    expect(list()[0]).toMatchObject({ deleted: true, kept: true })
    client.deleteMessage?.mockRejectedValueOnce(new Error('x'))
    await actions.deleteMessage(message('m2'))
    expect(toasts()).toEqual(['Could not delete the message'])
  })

  it('reacting adds, and reacting again with the same emoji removes', async () => {
    const plain = message('m1')
    client.react?.mockResolvedValue(plain)
    client.unreact?.mockResolvedValue(plain)
    await actions.toggleReaction(plain, '👍')
    expect(client.react).toHaveBeenCalledWith('m1', '👍')
    const reacted = message('m1', { reactions: [{ key: '👍', count: 1, me: true, senders: [] }] })
    await actions.toggleReaction(reacted, '👍')
    expect(client.unreact).toHaveBeenCalledWith('m1', '👍')
    const others = message('m1', { reactions: [{ key: '👍', count: 1, me: false, senders: [] }] })
    await actions.toggleReaction(others, '👍')
    expect(client.react).toHaveBeenCalledTimes(2)
  })

  it('a failed reaction or bookmark shows a message', async () => {
    client.react?.mockRejectedValue(new Error('x'))
    client.bookmark?.mockRejectedValue(new Error('x'))
    await actions.toggleReaction(message('m1'), '👍')
    await actions.toggleBookmark(message('m1'))
    expect(toasts()).toEqual(['Could not send the reaction', 'Could not change the bookmark'])
  })

  it('bookmark toggles by the current state', async () => {
    client.bookmark?.mockResolvedValue(message('m1', { bookmarked_at: 9 }))
    await actions.toggleBookmark(message('m1'))
    expect(client.bookmark).toHaveBeenCalledWith('m1', true)
    client.bookmark?.mockResolvedValue(message('m1'))
    await actions.toggleBookmark(message('m1', { bookmarked_at: 9 }))
    expect(client.bookmark).toHaveBeenLastCalledWith('m1', false)
    expect(toasts()).toEqual(['Saved to bookmarks', 'Bookmark removed'])
  })

  it('typing never throws, even when the core says no', async () => {
    client.setTyping?.mockRejectedValue(new Error('x'))
    expect(() => actions.setTyping('c1', true)).not.toThrow()
    await Promise.resolve()
    expect(client.setTyping).toHaveBeenCalledWith('c1', true)
  })

  it('saying which chat is open never throws, also not with an older core', async () => {
    client.setViewing?.mockRejectedValue(new Error('x'))
    expect(() => actions.setViewing('c1', true)).not.toThrow()
    await Promise.resolve()
    expect(client.setViewing).toHaveBeenCalledWith('c1', true)
  })
})

describe('sending from old messages', () => {
  const quoted = message('old', { chat_id: 'c1', text: 'back then', timestamp: 5 })

  beforeEach(() => {
    state.past = {
      key: 'chat:c1',
      chatIds: ['c1'],
      messages: [quoted],
      from: 5,
      to: 5,
      hasMore: false,
      loadingOlder: false,
      loadingNewer: false,
    }
    state.toLatest = vi.fn(() => {
      state.past = null
    })
  })

  it('goes to the latest messages and keeps the quote', async () => {
    await actions.sendText('c1', 'yes', { reply_to: 'old' })
    expect(state.toLatest).toHaveBeenCalled()
    expect(client.sendMessage).toHaveBeenCalled()
  })

  it('goes to the latest when something is forwarded into the chat', async () => {
    client.forward?.mockResolvedValue(served('t'))
    await actions.forward(quoted, ['c1'])
    expect(state.toLatest).toHaveBeenCalled()
  })

  it('stays for an answer in a thread, and for another chat', async () => {
    await actions.sendText('c1', 'yes', { thread_root: 'old' })
    await actions.sendText('g1', 'hi')
    expect(state.toLatest).not.toHaveBeenCalled()
  })

  it('shows the quoted text at once', async () => {
    state.prefs = { ...state.prefs, undoSend: 5 }
    void actions.sendText('c1', 'yes', { reply_to: 'old' })
    expect(list()[0]?.reply_to?.text).toBe('back then')
  })
})
