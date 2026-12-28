import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { withoutEmoji } from '../../../../fonts.mts'

const { resolve } = createRequire(import.meta.url)
const main = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8')
const packages = [...main.matchAll(/'(@fontsource-variable\/[^']+)'/g)].map(
  ([, name]) => name ?? '',
)

/** Whether one of the fonts in this CSS is used for a character. */
function has(css: string, char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return [...css.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/gi)].some(
    ([, from = '', to = from]) => code >= parseInt(from, 16) && code <= parseInt(to, 16),
  )
}

describe('fonts for text', () => {
  it('takes emoji out of a range and keeps what is around them', () => {
    expect(withoutEmoji('a{unicode-range: U+20-7E, U+2B1A-2B1D, U+2764, U+A9;}')).toBe(
      'a{unicode-range: U+20-7E, U+2B1A, U+2B1D, U+A9;}',
    )
  })

  it('leaves the emoji to the emoji font', () => {
    expect(packages).toHaveLength(3)
    for (const name of packages) {
      const css = withoutEmoji(readFileSync(resolve(`${name}/index.css`), 'utf8'))
      for (const emoji of '❤♥☀⚠⚡▶◀⬜⬛⬆↔↩↪Ⓜ⏏▪😀')
        expect([name, emoji, has(css, emoji)]).toEqual([name, emoji, false])
      for (const text of 'aé0#€→•™©…')
        expect([name, text, has(css, text)]).toEqual([name, text, true])
      expect(css).not.toMatch(/unicode-range:\s*[;}]|NaN/)
    }
  })
})
