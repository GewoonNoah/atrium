import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { EMOJI_STYLES, installedEmojiStyles } from './emojiStyle'

const styles = (name: string): string =>
  readFileSync(new URL(`../styles/${name}.css`, import.meta.url), 'utf8')

describe('emoji styles', () => {
  it('finds the styles that have a font on this device', async () => {
    const face = (family: string, there: boolean): FontFace =>
      ({ family, load: () => (there ? Promise.resolve() : Promise.reject(new Error())) }) as never
    const found = await installedEmojiStyles([
      face('"Emoji Google"', true),
      face('Emoji Apple', true),
      face('Emoji Microsoft', false),
      face('Inter Variable', true),
    ])
    expect(found.map((s) => s.id)).toEqual(['apple', 'google'])
  })

  it('has a font and a rule for every style', () => {
    const css = styles('customize')
    for (const { id, family } of EMOJI_STYLES) {
      expect(css).toContain(`font-family: '${family}';`)
      expect(css).toContain(`:root[data-emoji-style='${id}'] {\n  --font-emoji: '${family}';`)
    }
  })

  // Emoji fonts also have digits, so they come after every font for text.
  it('comes last in every list of fonts', () => {
    for (const name of ['tokens', 'customize', 'infaris', 'zinc'])
      for (const [, list] of styles(name).matchAll(/--font-(?:sans|mono):([^;]+);/g))
        expect(list).toMatch(/(?:sans-serif|monospace),\s+var\(--font-emoji\)$/)
  })
})
