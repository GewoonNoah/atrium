import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  calls: {} as Record<string, unknown>,
  hands: { on: false },
}))
vi.mock('@/store', () => ({ useStore: { getState: () => state.store } }))
vi.mock('@/calls', () => ({ useCalls: { getState: () => state.calls } }))
vi.mock('./handsfree', () => ({ useHands: { getState: () => state.hands } }))
const media: object[] = []
vi.stubGlobal('document', { querySelectorAll: () => media })
const { busyNow } = await import('./busy')

beforeEach(() => {
  media.length = 0
  state.hands = { on: false }
  state.calls = { mine: null, starting: null, calls: {} }
  state.store = {
    dialog: null,
    editing: null,
    login: { busy: false, step: null },
    held: {},
    messages: { a: [{ id: 'm1', status: 'sent' }] },
    mail: { drafts: [{ state: 'writing', files: [] }] },
  }
})

it('is free when nothing goes on, also with a draft that is kept', () => {
  expect(busyNow()).toBe(false)
})

it.each([
  ['a dialog', { dialog: { type: 'poll' } }],
  ['a message that is being changed', { editing: {} }],
  ['a sign-in', { login: { busy: false, step: {} } }],
  ['a message that can be taken back', { held: { t: 1 } }],
  ['a message on its way', { messages: { a: [{ id: 'pending:t', status: 'pending' }] } }],
  ['a mail with a file', { mail: { drafts: [{ state: 'writing', files: [{}] }] } }],
  ['a mail on its way', { mail: { drafts: [{ state: 'sending', files: [] }] } }],
])('is busy with %s', (_, change) => {
  Object.assign(state.store, change)
  expect(busyNow()).toBe(true)
})

it('is busy with a call and with hands-free', () => {
  state.calls.calls = { k: {} }
  expect(busyNow()).toBe(true)
  state.calls.calls = {}
  state.hands = { on: true }
  expect(busyNow()).toBe(true)
})

it('waits for a voice message, not for a GIF that repeats', () => {
  media.push({ paused: false, ended: false, muted: true })
  expect(busyNow()).toBe(false)
  media.push({ paused: false, ended: false, muted: false })
  expect(busyNow()).toBe(true)
})
