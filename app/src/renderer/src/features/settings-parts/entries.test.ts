import { describe, expect, it } from 'vitest'
import { COMMAND_BAR_SETTINGS, SETTING_ENTRIES } from './entries'
import { SECTION_TITLES } from './kit'
import { searchSettings } from './search'

const first = (q: string): string | undefined =>
  searchSettings(COMMAND_BAR_SETTINGS, q, SECTION_TITLES)[0]?.id

describe('SETTING_ENTRIES', () => {
  it('has every setting once', () => {
    const ids = SETTING_ENTRIES.map((e) => e.id)
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
  })
  it('finds the key for GIFs by what people call it', () => {
    for (const q of ['gif', 'gif api key', 'giphy', 'gif key', 'gif api key toevoegen'])
      expect(first(q), q).toBe('giphy-key')
  })
  it('finds the switch for agent messages', () =>
    expect(first('agent messages')).toBe('agent-messages'))
  it('finds the key for AI', () => expect(first('ai api key')).toBe('ai-key'))
})
