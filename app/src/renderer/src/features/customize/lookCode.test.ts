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
      compact: true,
      messageStyle: 'flat',
      bubbleWidth: 'wide',
      corners: 'square',
      chatBackground: 'dots',
      font: 'system',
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
