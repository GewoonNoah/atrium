import { describe, expect, it } from 'vitest'
import { defaultPrefs, type Prefs } from '@/lib/prefs'
import { decodeLook, encodeLook } from './lookCode'

const prefs = (patch: Partial<Prefs> = {}): Prefs => ({ ...defaultPrefs, ...patch })

describe('look codes', () => {
  it('round-trips every setting of a look', () => {
    const look = prefs({
      theme: 'dark',
      darkVariant: 'black',
      accent: '#7c3aed',
      lightColors: { bg: '#fff4e0', sidebar: '#ffe9c0', bubble: '#ffe0b0', text: '#301800' },
      darkColors: { bg: '#10203a', sidebar: '#0c1830', bubble: '#1c3050', text: '#e0ecff' },
      compact: true,
      messageStyle: 'flat',
      bubbleWidth: 'wide',
      corners: 'square',
      chatBackground: 'dots',
      font: 'system',
      emojiStyle: 'apple',
      iconColor: '#7c3aed',
      iconStyle: 'dark',
      showAvatars: false,
      logoSize: 'large',
      clock: '12',
      inboxWidth: 400,
      panelSide: 'left',
      textSize: 'large',
    })
    const decoded = decodeLook(encodeLook(look))
    expect(decoded.ok).toBe(true)
    if (decoded.ok) expect({ ...defaultPrefs, ...decoded.patch }).toEqual(look)
  })

  it('leaves out a picture of your own', () => {
    const code = encodeLook(prefs({ chatBackground: 'photo-mb3k2x1qab12c' }))
    expect(code).not.toContain('background')
    expect(decodeLook(code).ok).toBe(true)
  })

  it('takes colours of your own away with a theme that has none', () => {
    const r = decodeLook('atrium-look-1 dark=dim darktext=#ABCDEF light=warm')
    expect(r).toEqual({
      ok: true,
      patch: {
        lightVariant: 'warm',
        darkVariant: 'dim',
        lightColors: {},
        darkColors: { text: '#abcdef' },
      },
    })
  })

  it('names the emoji only when they are not those of the system', () => {
    expect(encodeLook(defaultPrefs)).not.toContain('emoji=')
    expect(encodeLook(prefs({ emojiStyle: 'google' }))).toContain('emoji=google')
  })

  it('names the icon of the app only when it is not the original', () => {
    expect(encodeLook(defaultPrefs)).not.toContain('icon')
    expect(encodeLook(prefs({ iconColor: 'accent' }))).toContain(' icon=accent')
    expect(encodeLook(prefs({ iconColor: 'url(x)' }))).not.toContain('icon')
    expect(decodeLook('atrium-look-1 icon=url').ok).toBe(false)
  })

  it('stays short', () => {
    expect(encodeLook(defaultPrefs).length).toBeLessThan(260)
  })

  it('accepts extra spaces and capital letters in a colour', () => {
    const r = decodeLook('  atrium-look-1   accent=#ABCDEF  ')
    expect(r).toEqual({ ok: true, patch: { accent: '#abcdef' } })
  })

  it.each([
    '',
    'hello',
    'atrium-look-1',
    'atrium-look-2 theme=dark',
    'atrium-look-1 theme=purple',
    'atrium-look-1 theme=dark theme=light',
    'atrium-look-1 unknown=1',
    'atrium-look-1 accent=red',
    'atrium-look-1 accent=#12345',
    'atrium-look-1 darkbg=red',
    'atrium-look-1 darkbg=#12345',
    'atrium-look-1 accent=url(x)',
    'atrium-look-1 inbox=100',
    'atrium-look-1 inbox=1e3',
    'atrium-look-1 theme=dark;}body{display:none',
    'atrium-look-1 theme=<script>',
    `atrium-look-1 ${'theme=dark '.repeat(60)}`,
    '__proto__=1',
    'atrium-look-1 __proto__=1',
    'atrium-look-1 constructor=1',
  ])('refuses %j', (code) => {
    expect(decodeLook(code).ok).toBe(false)
  })
})
