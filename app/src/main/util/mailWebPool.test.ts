import { describe, expect, it } from 'vitest'
import { pagesFor, pagesToEnd } from './mailWebPool'

const page = (id: string, lastUsed: number, more = {}) => ({
  ...{ id, lastUsed, visible: false, busy: false },
  ...more,
})

it('keeps more pages on a computer with more memory', () => {
  // A computer says a little less than what is in it.
  const pages = [4, 7.7, 15.5, 31.2, 62.5, 126].map((gb) => pagesFor(gb * 1024 ** 3))
  expect(pages).toEqual([2, 2, 2, 4, 8, 8])
})

describe('pagesToEnd', () => {
  it('ends the least recently used ones', () => {
    const pages = [page('a', 3), page('b', 1), page('c', 2)]
    expect(pagesToEnd(pages, 3)).toEqual([])
    expect(pagesToEnd(pages, 3, 1)).toEqual(['b'])
    expect(pagesToEnd(pages, 1)).toEqual(['b', 'c'])
  })
  it('never ends the one on the screen, and one with a mail being written last', () => {
    const pages = [page('a', 1, { visible: true }), page('b', 2, { busy: true }), page('c', 3)]
    expect(pagesToEnd(pages, 2)).toEqual(['c'])
    expect(pagesToEnd(pages, 1)).toEqual(['c', 'b'])
  })
})
