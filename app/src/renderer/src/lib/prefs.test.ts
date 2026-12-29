import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultPrefs,
  flushDrafts,
  isQuiet,
  quietHoursEnd,
  loadDrafts,
  loadPrefs,
  privacyOf,
  storiesShown,
  privateByDefault,
  saveDrafts,
  savePrefs,
  withChatPref,
  withIncognito,
  type Prefs,
} from './prefs'

let data: Record<string, string>

beforeEach(() => {
  data = {}
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => {
      data[k] = v
    },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const prefs = (patch: Partial<Prefs> = {}): Prefs => ({ ...defaultPrefs, ...patch })

describe('a second account that had a conversation of its own', () => {
  it('keeps reading privately and the draft in the one conversation', () => {
    localStorage.setItem(
      'atrium.prefs',
      JSON.stringify({ chats: { 'c:p1': { sound: 'x' }, 'c:p1@a2': { incognito: true } } }),
    )
    expect(loadPrefs().chats).toEqual({ 'c:p1': { sound: 'x', incognito: true } })
    localStorage.setItem(
      'atrium.drafts',
      JSON.stringify({ 'c:p1@a2': { text: 'Hi', at: 5 }, 'chat:x@y': { text: 'Yo', at: 6 } }),
    )
    expect(loadDrafts()).toEqual({
      'c:p1': { text: 'Hi', at: 5 },
      'chat:x@y': { text: 'Yo', at: 6 },
    })
  })
})

describe('loadPrefs', () => {
  it('returns the defaults when nothing is stored', () => {
    expect(loadPrefs()).toEqual(defaultPrefs)
  })

  it('round-trips', () => {
    savePrefs(prefs({ theme: 'dark', undoSend: 10, hotkeys: { palette: 'mod+p' } }))
    expect(loadPrefs()).toMatchObject({
      theme: 'dark',
      undoSend: 10,
      hotkeys: { palette: 'mod+p' },
    })
  })

  it('fills in settings that older versions did not store', () => {
    data['atrium.prefs'] = JSON.stringify({ theme: 'light' })
    expect(loadPrefs()).toEqual({ ...defaultPrefs, theme: 'light' })
  })

  it('moves the old indigo default to the new one, but keeps indigo chosen later', () => {
    data['atrium.prefs'] = JSON.stringify({ accent: 'indigo' })
    expect(loadPrefs().accent).toBe('teal')
    data['atrium.prefs'] = JSON.stringify({ accent: 'rose' })
    expect(loadPrefs().accent).toBe('rose')
    savePrefs(prefs({ accent: 'indigo' }))
    expect(loadPrefs().accent).toBe('indigo')
    data['atrium.prefs'] = JSON.stringify({ accent: 'indigo', defaultsVersion: 2 })
    expect(loadPrefs().accent).toBe('indigo')
  })

  it('moves the old quiet logos to colour, but keeps quiet chosen later', () => {
    data['atrium.prefs'] = JSON.stringify({ logoTone: 'quiet', defaultsVersion: 2 })
    expect(loadPrefs().logoTone).toBe('color')
    savePrefs(prefs({ logoTone: 'quiet' }))
    expect(loadPrefs().logoTone).toBe('quiet')
  })

  it.each(['{', 'not json', '', 'null', '[]', '5', '"text"', 'true'])(
    'survives damaged storage %j',
    (raw) => {
      data['atrium.prefs'] = raw
      expect(loadPrefs()).toEqual(defaultPrefs)
    },
  )

  it('drops values of the wrong kind but keeps the good ones', () => {
    data['atrium.prefs'] = JSON.stringify({
      theme: 'dark',
      hotkeys: null,
      chats: [],
      snippets: 'nope',
      undoSend: '5',
      compact: 1,
    })
    const loaded = loadPrefs()
    expect(loaded.theme).toBe('dark')
    expect(loaded.hotkeys).toEqual({})
    expect(loaded.chats).toEqual({})
    expect(loaded.snippets).toEqual([])
    expect(loaded.undoSend).toBe(0)
    expect(loaded.compact).toBe(false)
  })

  it('does not keep unknown keys', () => {
    data['atrium.prefs'] = JSON.stringify({ evil: true })
    expect(loadPrefs()).not.toHaveProperty('evil')
  })

  it('works when storage is not available at all', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    })
    expect(loadPrefs()).toEqual(defaultPrefs)
    expect(() => savePrefs(defaultPrefs)).not.toThrow()
  })
})

describe('loadDrafts and saveDrafts', () => {
  it('keeps good drafts and drops damaged ones', () => {
    data['atrium.drafts'] = JSON.stringify({
      a: { text: 'hello', at: 5 },
      b: null,
      c: 'text',
      d: { text: 3, at: 1 },
    })
    expect(loadDrafts()).toEqual({ a: { text: 'hello', at: 5 } })
  })

  it.each(['{', '[]', 'null', ''])('survives %j', (raw) => {
    data['atrium.drafts'] = raw
    expect(loadDrafts()).toEqual({})
  })

  it('writes after a short pause, once', () => {
    vi.useFakeTimers()
    saveDrafts({ a: { text: '1', at: 1 } })
    saveDrafts({ a: { text: '12', at: 2 } })
    expect(data['atrium.drafts']).toBeUndefined()
    vi.advanceTimersByTime(300)
    expect(JSON.parse(data['atrium.drafts'] as string)).toEqual({ a: { text: '12', at: 2 } })
  })

  it('writes the last words at once when the window closes', () => {
    vi.useFakeTimers()
    saveDrafts({ a: { text: '123', at: 3 } })
    flushDrafts()
    expect(JSON.parse(data['atrium.drafts'] as string)).toEqual({ a: { text: '123', at: 3 } })
    // Later another window can have written there: nothing old goes over it.
    data['atrium.drafts'] = '{}'
    flushDrafts()
    vi.advanceTimersByTime(300)
    expect(data['atrium.drafts']).toBe('{}')
  })
})

describe('privacyOf', () => {
  it('follows the general settings', () => {
    expect(privacyOf(prefs(), 'k')).toEqual({ receipts: true, typing: true })
    expect(privacyOf(prefs({ hideReceipts: true }), 'k')).toEqual({ receipts: false, typing: true })
    expect(privacyOf(prefs({ hideTyping: true }), 'k')).toEqual({ receipts: true, typing: false })
  })

  it('incognito in one chat hides both, whatever the general setting', () => {
    const p = prefs({ chats: { k: { incognito: true } } })
    expect(privacyOf(p, 'k')).toEqual({ receipts: false, typing: false })
    expect(privacyOf(p, 'other')).toEqual({ receipts: true, typing: true })
  })

  it('a chat can be open although the general setting hides everything', () => {
    const p = prefs({ hideReceipts: true, hideTyping: true, chats: { k: { incognito: false } } })
    expect(privacyOf(p, 'k')).toEqual({ receipts: true, typing: true })
  })

  it('a chat entry without incognito follows the general setting', () => {
    const p = prefs({ hideReceipts: true, chats: { k: { sound: 'pop' } } })
    expect(privacyOf(p, 'k')).toEqual({ receipts: false, typing: true })
  })
})

describe('reading privately by default', () => {
  const all = { hideReceipts: true, hideTyping: true }

  it('is on when reading is hidden, also while typing shows', () => {
    expect(privateByDefault(prefs(all))).toBe(true)
    expect(privateByDefault(prefs({ hideReceipts: true }))).toBe(true)
    expect(privateByDefault(prefs({ hideTyping: true }))).toBe(false)
    expect(privateByDefault(prefs())).toBe(false)
  })

  it('keeps a choice for one chat only while it differs from the default', () => {
    const chats = withIncognito(prefs(all), 'k', false)
    expect(chats).toEqual({ k: { incognito: false } })
    expect(withIncognito(prefs({ ...all, chats }), 'k', true)).toEqual({})
    expect(withIncognito(prefs({ hideTyping: true }), 'k', true)).toEqual({
      k: { incognito: true },
    })
  })

  it('turning a chat off and on again keeps typing visible when only reading is hidden', () => {
    const general = { hideReceipts: true }
    const chats = withIncognito(prefs(general), 'k', false)
    expect(privacyOf(prefs({ ...general, chats }), 'k')).toEqual({ receipts: true, typing: true })
    const back = withIncognito(prefs({ ...general, chats }), 'k', true)
    expect(privacyOf(prefs({ ...general, chats: back }), 'k')).toEqual({
      receipts: false,
      typing: true,
    })
  })

  it('going back to the general setting keeps the sound of the chat', () => {
    const p = prefs({ chats: { k: { incognito: true, sound: 'pop' }, other: { sound: 'soft' } } })
    expect(withChatPref(p, 'k', { incognito: undefined })).toEqual({
      k: { sound: 'pop' },
      other: { sound: 'soft' },
    })
  })
})

describe('isQuiet', () => {
  it('is quiet until the end time, forever at -1, and not at 0', () => {
    expect(isQuiet(prefs({ quietUntil: 0 }), 100)).toBe(false)
    expect(isQuiet(prefs({ quietUntil: 101 }), 100)).toBe(true)
    expect(isQuiet(prefs({ quietUntil: 100 }), 100)).toBe(false)
    expect(isQuiet(prefs({ quietUntil: -1 }), 100)).toBe(true)
  })

  const at = (hours: number, minutes = 0): number =>
    new Date(2026, 11, 24, hours, minutes).getTime()
  const night = { quietHours: true, quietFrom: '22:00', quietTo: '07:00' }

  it('is quiet in the quiet hours, also past midnight', () => {
    expect(isQuiet(prefs(night), at(21, 59))).toBe(false)
    expect(isQuiet(prefs(night), at(22))).toBe(true)
    expect(isQuiet(prefs(night), at(3))).toBe(true)
    expect(isQuiet(prefs(night), at(7))).toBe(false)
    expect(isQuiet(prefs({ ...night, quietHours: false }), at(3))).toBe(false)
  })

  it('knows hours within one day, and ignores times that are none', () => {
    const lunch = { quietHours: true, quietFrom: '12:00', quietTo: '13:30' }
    expect(isQuiet(prefs(lunch), at(12, 45))).toBe(true)
    expect(isQuiet(prefs(lunch), at(13, 30))).toBe(false)
    expect(isQuiet(prefs({ ...night, quietTo: 'soon' }), at(3))).toBe(false)
    expect(isQuiet(prefs({ ...night, quietTo: '22:00' }), at(3))).toBe(false)
  })

  it('tells when the quiet hours end', () => {
    expect(quietHoursEnd(prefs(night), at(23))).toBe(new Date(2026, 11, 25, 7).getTime())
    expect(quietHoursEnd(prefs(night), at(3))).toBe(at(7))
    expect(quietHoursEnd(prefs(night), at(12))).toBe(0)
  })
})

describe('storiesShown', () => {
  it('goes along with the receipts, unless you chose something else', () => {
    expect(storiesShown(prefs())).toBe(true)
    expect(storiesShown(prefs({ hideReceipts: true }))).toBe(false)
    expect(storiesShown(prefs({ hideReceipts: true, storyViews: 'always' }))).toBe(true)
    expect(storiesShown(prefs({ storyViews: 'never' }))).toBe(false)
  })
})
