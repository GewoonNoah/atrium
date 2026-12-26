import { describe, expect, it } from 'vitest'
import { deriveAccent } from './accent'
import { contrast } from './colors'
import { cleanColors, colorOf, fitSurface, schemeOf, withOwnColors } from './ownColors'
import { ACCENTS, PALETTES, type Palette } from './palette'

const AA = 4.5
const SURFACES = ['bg', 'rail', 'field', 'hover', 'bubble', 'rail-active']
const HARD = [
  '#ffffff',
  '#000000',
  '#808080',
  '#ffeb3b',
  '#00ff00',
  '#ff0000',
  '#0000ff',
  '#1a2b4c',
]
const t = (p: Palette, name: string): string => p.tokens[name] ?? '#ff00ff'

describe.each(Object.entries(PALETTES))('own colours on %s', (_name, base) => {
  it('is the theme itself without any', () => {
    expect(withOwnColors(base, {})).toBe(base)
  })

  it.each(HARD)('stays readable with %s', (color) => {
    for (const colors of [
      { bg: color },
      { sidebar: color },
      { bubble: color },
      { text: color },
      { bg: color, sidebar: '#335577', bubble: '#ffccee', text: color },
    ]) {
      const p = withOwnColors(base, colors)
      for (const surface of SURFACES)
        for (const ink of ['text', 'soft', 'muted', 'danger', 'warn'])
          expect(
            contrast(t(p, ink), t(p, surface)),
            `${ink} on ${surface} of ${JSON.stringify(colors)}`,
          ).toBeGreaterThanOrEqual(AA)
      expect(contrast(t(p, 'danger'), t(p, 'danger-soft'))).toBeGreaterThanOrEqual(AA)
      for (const hex of [...ACCENTS.map((a) => a.hex), '#ffffff', '#000000', '#00ff00']) {
        const a = deriveAccent(hex, p)
        const about = `${hex} on ${JSON.stringify(colors)}`
        expect(contrast(a.onAccent, a.accent), about).toBeGreaterThanOrEqual(AA)
        expect(contrast(a.onAccent, a.hover), about).toBeGreaterThanOrEqual(AA)
        expect(contrast(a.accent, t(p, 'bg')), about).toBeGreaterThanOrEqual(1.8)
        for (const surface of [...SURFACES.map((s) => t(p, s)), a.soft])
          expect(contrast(a.link, surface), about).toBeGreaterThanOrEqual(AA)
        expect(contrast(t(p, 'muted'), a.soft), about).toBeGreaterThanOrEqual(AA)
      }
    }
  })
})

describe('own colours', () => {
  const dark = PALETTES.dark as Palette

  it('uses a colour that fits exactly as it was chosen', () => {
    const p = withOwnColors(dark, { bg: '#10203a', sidebar: '#0c1830', bubble: '#1c3050' })
    expect([colorOf(p, 'bg'), colorOf(p, 'sidebar'), colorOf(p, 'bubble')]).toEqual([
      '#10203a',
      '#0c1830',
      '#1c3050',
    ])
  })

  it('takes the other surfaces along with the background', () => {
    const p = withOwnColors(dark, { bg: '#10203a' })
    for (const name of ['rail', 'field', 'hover', 'bubble', 'border'])
      expect(t(p, name)).not.toBe(t(dark, name))
    expect(contrast(t(p, 'border-strong'), t(p, 'bg'))).toBeGreaterThanOrEqual(1.3)
  })

  it('keeps a background inside its scheme', () => {
    expect(schemeOf('#10203a')).toBe('dark')
    expect(schemeOf('#fff0d0')).toBe('light')
    expect(fitSurface('#10203a', 'dark')).toBe('#10203a')
    expect(schemeOf(fitSurface('#10203a', 'light'))).toBe('light')
    expect(schemeOf(fitSurface('#ffffff', 'dark'))).toBe('dark')
  })

  it('drops everything that is not a colour', () => {
    expect(
      cleanColors({ text: '#ABCDEF', bg: 'url(x)', sidebar: 5, bubble: '#fff', other: '#000000' }),
    ).toEqual({ text: '#abcdef' })
    for (const bad of [null, undefined, 'x', 3, []]) expect(cleanColors(bad)).toEqual({})
  })
})
