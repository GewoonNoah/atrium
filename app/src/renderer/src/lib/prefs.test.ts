import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultPrefs,
  isQuiet,
  loadDrafts,
  loadPrefs,
  privacyOf,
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

  it('is on only when both reading and typing are hidden', () => {
    expect(privateByDefault(prefs(all))).toBe(true)
    expect(privateByDefault(prefs({ hideReceipts: true }))).toBe(false)
    expect(privateByDefault(prefs())).toBe(false)
  })

  it('keeps a choice for one chat only while it differs from the default', () => {
    const chats = withIncognito(prefs(all), 'k', false)
    expect(chats).toEqual({ k: { incognito: false } })
    expect(withIncognito(prefs({ ...all, chats }), 'k', true)).toEqual({})
    expect(withIncognito(prefs({ hideReceipts: true }), 'k', true)).toEqual({
      k: { incognito: true },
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
})
