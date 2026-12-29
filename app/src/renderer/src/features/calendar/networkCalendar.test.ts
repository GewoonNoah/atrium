import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  accounts: {} as Record<string, unknown>,
  overview: null as unknown,
  web: false,
}))
vi.mock('@/store', () => ({ useStore: (pick: (s: unknown) => unknown) => pick(state) }))
vi.mock('@/store/calendar', () => ({
  useCalendar: (pick: (s: unknown) => unknown) => pick(state),
  useCanConnect: () => true,
}))
vi.mock('@/lib/web', () => ({
  get isWebVersion() {
    return state.web
  },
}))
const { NetworkCalendar } = await import('./NetworkCalendar')
const shown = (): string => renderToStaticMarkup(createElement(NetworkCalendar, { accountId: 'a' }))

beforeEach(() => {
  state.accounts = { a: { id: 'a', network: 'teams', handle: 'me@example.com' } }
  state.overview = { accounts: [], calendars: [] }
  state.web = false
})

describe('the calendar of a chat account', () => {
  it('is offered after Teams', () => {
    expect(shown()).toContain('Connect the calendar of me@example.com')
  })

  it('has a button without an address too', () => {
    state.accounts = { a: { id: 'a', network: 'teams' } }
    expect(shown()).toContain('Connect the calendar as well')
  })

  it('is not offered for other networks, or when it is there', () => {
    state.overview = {
      accounts: [{ provider: 'microsoft', email: 'me@example.com' }],
      calendars: [],
    }
    expect(shown()).toBe('')
    state.overview = { accounts: [], calendars: [] }
    state.accounts = { a: { id: 'a', network: 'slack', handle: 'me@example.com' } }
    expect(shown()).toBe('')
  })

  it('points to the app in the browser, where Microsoft cannot sign in', () => {
    state.web = true
    expect(shown()).toContain('in the Atrium app')
    expect(shown()).not.toContain('<button')
  })
})
