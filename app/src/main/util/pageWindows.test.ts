import { expect, it } from 'vitest'
import { pageQuery, parsePages, parsePlace, placeOf } from './pageWindows'

it('takes only a page and a key that can be one', () => {
  expect(parsePlace({ view: 'mail', key: 'm1' })).toEqual({ view: 'mail', key: 'm1' })
  expect(parsePlace({ view: 'inbox', key: 5 })).toEqual({ view: 'inbox' })
  expect(parsePlace({ view: 'inbox', key: 'x'.repeat(501) })).toEqual({ view: 'inbox' })
  for (const bad of [null, 'mail', {}, { view: '../x' }, { view: 'a&b' }])
    expect(parsePlace(bad)).toBeNull()
})

it('finds back in the address what a window shows', () => {
  const place = { view: 'inbox', key: 'c:1&page=mail' }
  expect(placeOf(`atrium://app/index.html?${pageQuery('id', place)}`)).toEqual(place)
  expect(placeOf('atrium://app/index.html')).toBeNull()
  expect(placeOf('')).toBeNull()
})

it('leaves out windows that were kept wrong', () => {
  expect(parsePages('x')).toEqual([])
  const bounds = { x: 1, y: 2, width: 800, height: 600, maximized: false }
  expect(
    parsePages([
      null,
      {},
      { place: { view: 'mail' }, bounds },
      { place: { view: 'inbox' }, bounds: 1 },
    ]),
  ).toEqual([
    { place: { view: 'mail' }, bounds },
    { place: { view: 'inbox' }, bounds: undefined },
  ])
  expect(parsePages(Array(20).fill({ place: { view: 'mail' } }))).toHaveLength(8)
})
