import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import type { AgentAppCall, Chat } from '@/api/types'
import { actCopy } from '@/lib/agentAct'
import { defaultPrefs } from '@/lib/prefs'
import { addChatPicture } from '@/lib/chatPictures'
import { answerAgentApp } from './agentApp'
import type { Get, Set } from './slice'
import type { AppState } from './types'

vi.mock('@/lib/chatPictures', async (original) => ({
  ...(await original<object>()),
  loadChatPictures: vi.fn(async () => undefined),
  addChatPicture: vi.fn(async () => 'photo-new123'),
}))

let state: AppState
const set: Set = (partial) => {
  state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
}
const get: Get = () => state
const answerAgentAppCall = vi.fn(async (_id: string, _body: unknown) => undefined)

const ask = async (type: string, data?: AgentAppCall['data'], until = Date.now() + 1000) => {
  await answerAgentApp({ id: 'a1', type, data, until }, get, set)
  return answerAgentAppCall.mock.lastCall?.[1] as { result?: unknown; error?: string } | undefined
}

beforeEach(() => {
  answerAgentAppCall.mockClear()
  vi.stubGlobal('window', {})
  setClient({
    answerAgentApp: answerAgentAppCall,
    agentAppFile: async (id: string) => new Blob([id]),
    chat: () => Promise.reject(new Error('Not found')),
  } as unknown as AtriumClient)
  state = {
    prefs: defaultPrefs,
    drafts: { 'chat:c1': { text: 'mine', at: 5 } },
    chats: { c1: { id: 'c1', kind: 'group', title: 'Team' } as Chat },
    showToast: vi.fn(),
    openChat: vi.fn(),
    openMessage: vi.fn(),
    adoptChats: vi.fn(),
    setPref: (key: string, value: unknown) => set({ prefs: { ...state.prefs, [key]: value } }),
    setDraft: vi.fn(),
  } as unknown as AppState
})

describe('what an AI agent asks of the window', () => {
  it('changes a setting and says what it is now', async () => {
    expect(await ask('settings.set', { settings: { compact: true } })).toEqual({
      result: { compact: true },
    })
    expect(state.prefs.compact).toBe(true)
    expect(state.showToast).toHaveBeenCalledOnce()
  })

  it('gives calendars a color, and takes only that back', async () => {
    set({ prefs: { ...defaultPrefs, calendarColors: { a: '#111111', z: '#222222' } } })
    const teal = { z: '#222222', a: '#0d9488', b: '#0d9488' }
    expect(await ask('calendar.color', { calendar_ids: ['a', 'b'], color: 'Teal' })).toEqual({
      result: teal,
    })
    expect(await ask('calendar.colors')).toEqual({ result: teal })
    const toast = vi.mocked(state.showToast).mock.lastCall?.[1] as { undo: () => void }
    toast.undo()
    expect(state.prefs.calendarColors).toEqual({ a: '#111111', z: '#222222' })
    await ask('calendar.color', { calendar_ids: ['a'], color: 'original' })
    expect(state.prefs.calendarColors).toEqual({ z: '#222222' })
    await ask('calendar.color', { calendar_ids: ['a'], color: '#0C1830' })
    expect(state.prefs.calendarColors.a).toBe('#0c1830')
  })

  it.each(['url(x)', '#fff', '', 3])('refuses %j as the color of a calendar', async (color) => {
    expect((await ask('calendar.color', { calendar_ids: ['a'], color }))?.error).toContain('color')
    expect(state.prefs).toBe(defaultPrefs)
  })

  it('adds a picture and turns it on', async () => {
    expect(await ask('background.add')).toEqual({ result: { chatBackground: 'photo-new123' } })
    expect(state.prefs.chatBackground).toBe('photo-new123')
    const file = vi.mocked(addChatPicture).mock.lastCall?.[0]
    expect(await file?.text()).toBe('a1')
  })

  it('keeps the background when the file is not a picture', async () => {
    vi.mocked(addChatPicture).mockRejectedValueOnce(new Error('This picture could not be read'))
    expect(await ask('background.add')).toEqual({ error: 'This picture could not be read' })
    expect(state.prefs).toBe(defaultPrefs)
    expect(state.showToast).not.toHaveBeenCalled()
  })

  it('changes nothing when one of the settings is wrong', async () => {
    const answer = await ask('settings.set', { settings: { compact: true, theme: 'pink' } })
    expect(answer?.error).toContain('theme')
    expect(state.prefs).toBe(defaultPrefs)
  })

  it('does nothing when nobody waits for it any more', async () => {
    expect(
      await ask('settings.set', { settings: { compact: true } }, Date.now() - 1),
    ).toBeUndefined()
    expect(state.prefs).toBe(defaultPrefs)
  })

  it('does not write over a draft of the user by accident', async () => {
    expect((await ask('drafts.set', { chat_id: 'c1', text: 'new' }))?.error).toContain('mine')
    expect(state.setDraft).not.toHaveBeenCalled()
    await ask('drafts.set', { chat_id: 'c1', text: 'new', replace: true })
    expect(state.setDraft).toHaveBeenCalledWith('chat:c1', 'new')
    expect((await ask('drafts.get'))?.result).toEqual([
      { chat_id: 'c1', chat: 'Team', text: 'mine', saved_at: 5 },
    ])
  })

  it('sets the options of a chat and refuses an unknown one', async () => {
    expect(
      (await ask('chat.set', { chat_id: 'c1', read_privately: true, sound: 'bell' }))?.result,
    ).toEqual({ chat_id: 'c1', read_privately: true, sound: 'bell' })
    expect(state.prefs.chats['chat:c1']).toEqual({ incognito: true, sound: 'bell' })
    await ask('chat.set', { chat_id: 'c1', read_privately: false, sound: 'usual' })
    expect(state.prefs.chats).toEqual({})
    expect((await ask('open', { chat_id: 'nope' }))?.error).toBe('Not found')
    expect((await ask('rm -rf'))?.error).toBeTruthy()
  })
})

describe('the question before an AI agent does something', () => {
  it('names the chat and marks what cannot be undone', () => {
    expect(actCopy({ kind: 'send', chat: 'Team', text: 'hi' }).title).toBe('Send this to Team?')
    expect(actCopy({ kind: 'delete', chat: 'Team' }).danger).toBe(true)
    expect(actCopy({ kind: 'vote', chat: 'Team' }).button).toBe('Take back')
    expect(actCopy({ kind: 'something_new', chat: 'Team' })).toMatchObject({ danger: true })
  })

  it('names the event as it is now, and says when all of a series goes', () => {
    const event = { calendar: 'Work', title: 'Lunch' }
    expect(actCopy({ kind: 'add_event', event }).title).toBe('Put Lunch in your calendar?')
    expect(
      actCopy({ kind: 'change_event', event: { ...event, title: 'Other' }, event_was: event })
        .title,
    ).toBe('Change Lunch in your calendar?')
    expect(actCopy({ kind: 'delete_series', event_was: event })).toMatchObject({
      title: 'Delete Lunch from your calendar, every time it repeats?',
      danger: true,
    })
  })
})
