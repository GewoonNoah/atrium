import { describe, expect, it } from 'vitest'
import original from '@/components/atrium.svg?raw'
import { appIconSvg, ICON_STYLES, iconHex, isIconColor } from './appIcon'
import { contrast } from './colors'
import { ACCENTS } from './palette'

const colours = [...ACCENTS.map((a) => a.hex), '#ffffff', '#000000', '#ffff00', '#808080']
const archOf = (svg: string): string =>
  /fill="([^"]+)"(?=[^<]*Z"\/>\s*<\/svg>)/.exec(svg)?.[1] ?? ''
const skyOf = (svg: string): string =>
  /id="sky"[\s\S]*?offset="\.48" stop-color="([^"]+)"/.exec(svg)?.[1] ?? ''

describe('the icon of the app', () => {
  it('is the logo itself until somebody chooses', () => {
    expect(appIconSvg(iconHex('original', 'blue'), 'color')).toBe(original)
    expect(iconHex('red; } body {', 'blue')).toBe(iconHex('original', 'blue'))
  })

  it('follows the accent colour when asked', () => {
    expect(iconHex('accent', 'blue')).toBe('#2563eb')
    expect(iconHex('accent', '#ABCDEF')).toBe('#abcdef')
  })

  it('knows which colours it takes', () => {
    for (const ok of ['original', 'accent', 'rose', '#12ab9F']) expect(isIconColor(ok)).toBe(true)
    for (const bad of ['', 'red', '#123', 'url(x)']) expect(isIconColor(bad)).toBe(false)
  })

  it('keeps the arch visible in every colour and style', () => {
    for (const hex of colours)
      for (const style of ICON_STYLES) {
        const svg = appIconSvg(hex, style)
        const arch = archOf(svg) === 'white' ? '#ffffff' : archOf(svg)
        expect(contrast(arch, skyOf(svg)), `${hex} ${style}`).toBeGreaterThan(2.8)
      }
  })

  it('only changes colours', () => {
    const shape = (svg: string): string => svg.replace(/#[0-9a-f]{6}\b|white/g, 'x')
    for (const style of ICON_STYLES)
      expect(shape(appIconSvg('#e11d48', style))).toBe(shape(original))
  })
})
