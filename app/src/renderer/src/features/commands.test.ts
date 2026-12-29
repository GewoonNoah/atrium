import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { chat } from '@/testing/fixtures'

vi.stubGlobal('location', { search: '' })
const { firstMatches, hotkeyActions, indexName, matches, writeNext } = await import('./commands')

describe('finding a name', () => {
  it('needs a word that starts with each word of the query', () => {
    expect(matches('van zo', 'Zoë van der Berg')).toBe(true)
    expect(matches('zoe', 'Zoë van der Berg')).toBe(true)
    expect(matches('BERG', 'zoe.berg@example.com')).toBe(true)
    // In the middle of a word, and half of the query.
    expect(matches('erg', 'Zoë van der Berg')).toBe(false)
    expect(matches('zoe piet', 'Zoë van der Berg')).toBe(false)
  })
  it('goes along with a query that changes', () => {
    expect(matches('zoe', 'Zoë')).toBe(true)
    expect(matches('piet', 'Zoë')).toBe(false)
    expect(matches('', 'Zoë')).toBe(true)
    expect(matches('zoe', 'Zoë')).toBe(true)
  })

  it('keeps the first matching chats in inbox order, including accented names and handles', () => {
    const list = ['Zoe Aberg', 'Berg/Zoë', 'Zoe', 'zoe.b@example.com', 'Zoë-Bakker'].map(
      (name) => ({ name, index: indexName(name) }),
    )
    expect(firstMatches(list, 'zoe B', 2)).toEqual([list[1], list[3]])
    expect(firstMatches(list, 'B ZOË', 3)).toEqual([list[1], list[3], list[4]])
    expect(firstMatches(list, '', 2)).toEqual([])
  })
})

describe('marking the inbox as read', () => {
  it('confirms once and sends all unread conversations together', () => {
    const openDialog = vi.fn<(dialog: { run: () => void }) => void>()
    const readAll = vi.fn()
    const chats = {
      a: chat('a', { contact_id: 'p', unread_count: 2 }),
      b: chat('b', { contact_id: 'p', unread_count: 1 }),
      c: chat('c', { kind: 'group', unread_count: 1 }),
      d: chat('d'),
    }
    hotkeyActions.readAll({ openDialog, readAll, chats } as unknown as AppState)
    expect(readAll).not.toHaveBeenCalled()
    expect(openDialog).toHaveBeenCalledOnce()
    openDialog.mock.calls[0]![0].run()
    expect(readAll).toHaveBeenCalledExactlyOnceWith(new Set(['c:p', 'chat:c']))
  })
})

describe('the shortcut to merge', () => {
  const press = (keys: Pick<AppState, 'cursorKey' | 'activeKey'>) => {
    const openDialog = vi.fn()
    hotkeyActions.merge({ ...keys, openDialog } as unknown as AppState)
    return openDialog
  }

  it('is about the marked chat, not the open one', () => {
    expect(press({ cursorKey: 'c:p2', activeKey: 'c:p1' })).toHaveBeenCalledWith({
      type: 'merge',
      key: 'c:p2',
    })
  })
  it('does nothing in a group', () => {
    expect(press({ cursorKey: null, activeKey: 'chat:g1' })).not.toHaveBeenCalled()
  })
})

describe('the shortcut to reply', () => {
  afterEach(() => vi.unstubAllGlobals())

  const press = (answering: string | null) => {
    const row = { dataset: { message: 'm1' }, dispatchEvent: vi.fn() }
    const field = { focus: vi.fn() }
    vi.stubGlobal('document', {
      activeElement: { closest: () => row },
      querySelector: (selector: string) => (selector === '[data-composer]' ? field : null),
    })
    hotkeyActions.msgReply({ replyTo: answering ? { id: answering } : null } as AppState)
    return { asked: row.dispatchEvent.mock.calls[0]?.[0]?.detail, focused: field.focus }
  }

  it('answers the message you walked to', () => {
    expect(press(null).asked).toEqual({ action: 'reply' })
    expect(press('m2').asked).toEqual({ action: 'reply' })
  })
  it('goes back to the field when that message is answered already', () => {
    const { asked, focused } = press('m1')
    expect(asked).toBeUndefined()
    expect(focused).toHaveBeenCalled()
  })
})

describe('picking a chat', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const pick = (touch: boolean) => {
    vi.useFakeTimers()
    const field = { focus: vi.fn() }
    vi.stubGlobal('window', { matchMedia: () => ({ matches: touch }) })
    vi.stubGlobal('document', { querySelector: () => field })
    writeNext()
    vi.runAllTimers()
    return field.focus
  }

  it('puts the cursor in the message field', () => {
    expect(pick(false)).toHaveBeenCalled()
  })
  it('keeps the on-screen keyboard away', () => {
    expect(pick(true)).not.toHaveBeenCalled()
  })
})
