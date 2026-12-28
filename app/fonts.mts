import type { Plugin } from 'vite'

/** What comes before the arrows, such as © and ™, is text in every font. */
const FIRST = 0x2190
const isEmoji = (code: number): boolean =>
  code >= FIRST && /\p{Extended_Pictographic}/u.test(String.fromCodePoint(code))

/**
 * The fonts for text also have a few emoji, such as ❤ and ⬜, in black. They come before the emoji font
 * in every list, so without this those would win from the ones in color.
 */
export function withoutEmoji(css: string): string {
  return css.replace(/(unicode-range:\s*)([^;}]+)/gi, (_, start: string, list: string) => {
    const kept: string[] = []
    for (const range of list.split(',')) {
      const [from = NaN, to = from] = range
        .trim()
        .replace(/^U\+/i, '')
        .split('-')
        .map((hex) => parseInt(hex, 16))
      // One more than the last, to close what is open.
      for (let code = from, open = -1; code <= to + 1; code++) {
        const keep = code <= to && !isEmoji(code)
        if (keep && open < 0) open = code
        if (keep || open < 0) continue
        const [a, b] = [open, code - 1].map((n) => n.toString(16).toUpperCase())
        kept.push(a === b ? `U+${a}` : `U+${a}-${b}`)
        open = -1
      }
    }
    return start + kept.join(', ')
  })
}

/** Leaves the emoji to the emoji font. See withoutEmoji. */
export function fonts(): Plugin {
  return {
    name: 'atrium-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]@fontsource-variable[\\/][^?]*\.css(?:\?|$)/.test(id)) return null
      return { code: withoutEmoji(code), map: null }
    },
  }
}
