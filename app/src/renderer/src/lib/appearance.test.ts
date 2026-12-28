import { beforeEach, describe, expect, it, vi } from 'vitest'
import { INBOX_WIDTH, lookOf } from './appearance'
import { defaultPrefs, loadPrefs } from './prefs'

beforeEach(() => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
})

describe('lookOf', () => {
  it('gives the default look for default settings', () => {
    const look = lookOf(defaultPrefs)
    expect(look).toMatchObject({
      scheme: 'light',
      variant: 'default',
      accent: 'teal',
      density: 'comfortable',
      messageStyle: 'bubbles',
      corners: 'soft',
      avatars: true,
      logoTone: 'color',
      inboxWidth: INBOX_WIDTH.normal,
    })
  })

  it('picks the variant that belongs to the resolved scheme', () => {
    const base = { ...defaultPrefs, lightVariant: 'warm', darkVariant: 'black' } as const
    expect(lookOf({ ...base, theme: 'light' }).variant).toBe('warm')
    expect(lookOf({ ...base, theme: 'dark' }).variant).toBe('black')
    expect(lookOf({ ...base, theme: 'system' }).variant).toBe('warm')
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
    expect(lookOf({ ...base, theme: 'system' })).toMatchObject({ scheme: 'dark', variant: 'black' })
  })

  it('survives damaged or hostile stored values', () => {
    const look = lookOf({
      theme: 5,
      accent: 'red;background:url(x)',
      messageStyle: {},
      corners: 'round',
      chatBackground: 'http://example.com/a.png',
      font: 'Comic Sans',
      emojiStyle: 'x; } body {',
      inboxWidth: 'wide',
      panelSide: null,
      showAvatars: 'no',
    } as never)
    expect(look).toMatchObject({
      accent: 'teal',
      messageStyle: 'bubbles',
      corners: 'soft',
      chatBackground: 'none',
      font: 'inter',
      emojiStyle: 'system',
      inboxWidth: INBOX_WIDTH.normal,
      panelSide: 'right',
    })
  })

  it('keeps the inbox width inside its range', () => {
    expect(lookOf({ ...defaultPrefs, inboxWidth: 5 }).inboxWidth).toBe(INBOX_WIDTH.min)
    expect(lookOf({ ...defaultPrefs, inboxWidth: 9999 }).inboxWidth).toBe(INBOX_WIDTH.max)
    expect(lookOf({ ...defaultPrefs, inboxWidth: 401.4 }).inboxWidth).toBe(401)
  })

  it('takes a picture only by its id', () => {
    const of = (chatBackground: string) =>
      lookOf({ ...defaultPrefs, chatBackground } as never).chatBackground
    expect(of('photo-mb3k2x1qab12c')).toBe('photo-mb3k2x1qab12c')
    expect(of('photo-x");}')).toBe('none')
    expect(of('photo-')).toBe('none')
  })

  it('accepts a free colour', () => {
    expect(lookOf({ ...defaultPrefs, accent: '#A1B2C3' }).accent).toBe('#A1B2C3')
  })
})

describe('older stored settings', () => {
  it('load with the new fields filled in', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ theme: 'dark', compact: true, textSize: 'large' }),
      setItem: () => undefined,
    })
    const prefs = loadPrefs()
    expect(prefs).toMatchObject({ theme: 'dark', compact: true, accent: 'teal', clock: 'system' })
  })
})
