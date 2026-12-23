import { describe, expect, it } from 'vitest'
import { putBack, setAside } from './sample'

function storage(start: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(start))
  return {
    get length() {
      return map.size
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  }
}
const all = (s: Storage): Record<string, string | null> =>
  Object.fromEntries(Array.from({ length: s.length }, (_, i) => [s.key(i), s.getItem(s.key(i)!)]))

describe('looking around with sample chats', () => {
  const mine = { 'atrium.prefs': '{"theme":"dark"}', 'atrium.sync.known': '["a"]' }

  it('puts back the settings from before, and drops what came in between', () => {
    const own = storage(mine)
    const tab = storage()
    setAside(own, tab)
    own.setItem('atrium.prefs', '{"theme":"light"}')
    own.setItem('atrium.drafts', '{"demo":1}')
    own.removeItem('atrium.sync.known')

    putBack(own, tab) // a reload while the sample chats are on
    expect(own.getItem('atrium.prefs')).toBe('{"theme":"light"}')

    putBack(own, storage()) // Atrium was closed: the tab has no mark any more
    expect(all(own)).toEqual(mine)
  })

  it('leaves everything alone when nothing was set aside', () => {
    const own = storage(mine)
    putBack(own, storage())
    expect(all(own)).toEqual(mine)
  })

  it('keeps what is there when what was set aside is damaged', () => {
    const own = storage({ ...mine, 'atrium.before-sample': '{' })
    putBack(own, storage())
    expect(all(own)).toEqual(mine)
  })
})
