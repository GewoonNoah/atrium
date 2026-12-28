import { describe, expect, it, vi } from 'vitest'

async function pageAt(search: string) {
  vi.resetModules()
  const window = { parent: {} }
  vi.stubGlobal('location', { search })
  vi.stubGlobal('window', window)
  return import('./page')
}

describe('what a page is', () => {
  it('leads when it is the main page', async () => {
    const page = await pageAt('')
    expect(page.isPane).toBe(false)
    expect(page.leads({ soloKey: null })).toBe(true)
    expect(page.leads({ soloKey: 'c:1' })).toBe(false)
    expect(page.startPlace).toBeNull()
  })
  it('starts as an extra page at the place in its address', async () => {
    const { placeQuery } = await pageAt('')
    const page = await pageAt(`?${placeQuery('a', { view: 'inbox', key: 'c:1' })}`)
    expect(page.isPane).toBe(true)
    expect(page.leads({ soloKey: null })).toBe(false)
    expect(page.startPlace).toEqual({ view: 'inbox', key: 'c:1' })
  })
  it('reads a place that can hold anything', async () => {
    const { readPlace } = await pageAt('')
    expect(readPlace(null)).toEqual({ view: 'inbox' })
    expect(readPlace({ view: 'add-account' })).toEqual({ view: 'inbox' })
    expect(readPlace({ view: 'calendar', key: 'x' })).toEqual({ view: 'calendar' })
    expect(readPlace({ view: 'mail', key: 'x'.repeat(501) })).toEqual({ view: 'mail' })
  })
})
