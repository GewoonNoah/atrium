import { describe, expect, it } from 'vitest'
import { textDiff, type Piece } from './textDiff'

/** "a [-old-]{+new+} b" */
const show = (pieces: Piece[]): string =>
  pieces
    .map((p) =>
      p.kind === 'same' ? p.text : p.kind === 'gone' ? `[-${p.text}-]` : `{+${p.text}+}`,
    )
    .join('')
const side = (pieces: Piece[], not: Piece['kind']): string =>
  pieces
    .filter((p) => p.kind !== not)
    .map((p) => p.text)
    .join('')

describe('what changed between two versions', () => {
  it.each([
    ['a word', 'See you at 3 today', 'See you at 4 today', 'See you at [-3-]{+4+} today'],
    ['an addition', 'See you', 'See you tomorrow', 'See you{+ tomorrow+}'],
    ['something left out', 'Yes, that is fine', 'Yes, fine', 'Yes, [-that is -]fine'],
    [
      'words next to each other as one',
      'Meet at the old station then',
      'Meet at the new harbour then',
      'Meet at the [-old station-]{+new harbour+} then',
    ],
    ['a time as a whole', 'At 15:00, ok?', 'At 16:30, ok?', 'At [-15:00-]{+16:30+}, ok?'],
    ['two additions apart', 'a b c', 'a x b y c', 'a {+x +}b{+ y+} c'],
    ['two places', 'Hi Ann, at 3?', 'Hi Bo, at 4?', 'Hi [-Ann-]{+Bo+}, at [-3-]{+4+}?'],
    ['an emoji as a whole', 'Nice 👩‍💻', 'Nice 👩‍🍳', 'Nice [-👩‍💻-]{+👩‍🍳+}'],
    ['a new line', 'one\ntwo', 'one\n\ntwo', 'one\n{+\n+}two'],
    ['all of it', 'Hello', 'Bye', '[-Hello-]{+Bye+}'],
    ['a text that is gone', 'Hello', '', '[-Hello-]'],
    ['nothing', 'Hello', 'Hello', 'Hello'],
    ['no text at all', '', '', ''],
  ])('marks %s', (_, before, after, marked) => {
    expect(show(textDiff(before, after))).toBe(marked)
  })

  it('takes a text that was written again as one change', () => {
    const before = 'I think the train is late, so start without me and keep a seat'
    const after = 'Good news: the car is fixed, and dinner is on me if we find a table'
    expect(textDiff(before, after)).toEqual([
      { kind: 'gone', text: before },
      { kind: 'new', text: after },
    ])
  })

  it('keeps both versions whole, also when they are very long', () => {
    const long = (word: string): string =>
      Array.from({ length: 6000 }, (_, i) => (i % 7 ? `w${i}` : `${word}${i}`)).join(' ')
    for (const [before, after] of [
      [long('a'), long('b')],
      ['a b c d e\nf', 'b a  c e d\n\nf g'],
    ] as const) {
      const pieces = textDiff(before, after)
      expect(side(pieces, 'new')).toBe(before)
      expect(side(pieces, 'gone')).toBe(after)
    }
  })
})
