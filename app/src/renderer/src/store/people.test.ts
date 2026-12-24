import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import { chat, contact } from '@/testing/fixtures'
import { createPeopleActions } from './people'
import type { Get, Set } from './slice'
import type { AppState } from './types'

let state: AppState
let actions: ReturnType<typeof createPeopleActions>
const contacts = vi.fn(async () => Object.values(state.contacts))

beforeEach(() => {
  contacts.mockClear()
  state = {
    chats: {
      wa: chat('wa', { contact_id: 'p1' }),
      tg: chat('tg', { contact_id: 'p2', account_id: 't1', network: 'telegram' }),
      other: chat('other', { contact_id: 'p3' }),
    },
    contacts: { p1: contact('p1'), p2: contact('p2'), p3: contact('p3') },
    activeKey: 'c:p2',
    cursorKey: 'c:p2',
    back: ['c:p3', 'c:p2'],
    ahead: [],
    drafts: { 'c:p2': { text: 'half a thought', at: 1 } },
    prefs: { chats: { 'c:p2': { incognito: true } } },
    setDraft: vi.fn(),
    setChatPref: vi.fn(),
    loadAll: vi.fn(async () => undefined),
    loadTimeline: vi.fn(async () => undefined),
  } as unknown as AppState
  setClient({
    mergeContacts: async (ids: string[]) => contact(ids[0] as string),
    contacts,
    suggestions: async () => [],
  } as unknown as AtriumClient)
  const set: Set = (partial) => {
    state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
  }
  const get: Get = () => state
  actions = createPeopleActions(set, get)
})

describe('mergeContacts', () => {
  it('keeps the open chat open when it becomes part of another conversation', async () => {
    await actions.mergeContacts(['p1', 'p2'])
    expect(state.chats.tg?.contact_id).toBe('p1')
    expect(state.chats.other?.contact_id).toBe('p3')
    expect(state.activeKey).toBe('c:p1')
    expect(state.cursorKey).toBe('c:p1')
    expect(state.back).toEqual(['c:p3', 'c:p1'])
    expect(state.loadTimeline).toHaveBeenCalledWith('c:p1')
  })

  it('leaves a chat with someone else open', async () => {
    state = { ...state, activeKey: 'c:p3' }
    await actions.mergeContacts(['p1', 'p2'])
    expect(state.activeKey).toBe('c:p3')
    expect(state.loadTimeline).not.toHaveBeenCalled()
  })

  it('takes the draft and the choices for the chat along', async () => {
    await actions.mergeContacts(['p1', 'p2'])
    expect(state.setDraft).toHaveBeenCalledWith('c:p1', 'half a thought')
    expect(state.setDraft).toHaveBeenCalledWith('c:p2', '')
    expect(state.setChatPref).toHaveBeenCalledWith('c:p1', { incognito: true })
  })

  it('does not write over a draft that is there already', async () => {
    state = { ...state, drafts: { ...state.drafts, 'c:p1': { text: 'mine', at: 2 } } }
    await actions.mergeContacts(['p1', 'p2'])
    expect(state.setDraft).not.toHaveBeenCalled()
  })

  it('does not fail when only reading the rest again does', async () => {
    contacts.mockRejectedValueOnce(new Error('offline'))
    await expect(actions.mergeContacts(['p1', 'p2'])).resolves.toBeUndefined()
    expect(state.activeKey).toBe('c:p1')
  })
})
