import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./web', () => ({ isWebVersion: true }))

/** The shortcuts in a tab, or in a window of its own once Atrium is installed. */
async function open(installed: boolean) {
  vi.resetModules()
  vi.stubGlobal('matchMedia', () => ({ matches: installed }))
  return import('./hotkeys')
}

afterEach(() => vi.unstubAllGlobals())

describe('shortcuts in a browser', () => {
  it('has other keys for a new chat in a tab, where the browser keeps Ctrl+N', async () => {
    const { findHotkey, keysOf } = await open(false)
    expect(keysOf('newChat', {})).toBe('mod+shift+o')
    expect(findHotkey('mod+shift+o', {})).toBe('newChat')
    expect(findHotkey('mod+n', {})).toBeNull()
  })

  it('keeps Ctrl+N in a window of its own', async () => {
    const { findHotkey, keysOf } = await open(true)
    expect(keysOf('newChat', {})).toBe('mod+n')
    expect(findHotkey('mod+shift+o', {})).toBeNull()
  })

  it('leaves the keys that somebody chose in the app as they are', async () => {
    const { findHotkey, keysOf } = await open(false)
    expect(keysOf('newChat', { newChat: 'n' })).toBe('n')
    expect(findHotkey('mod+shift+o', { theme: 'mod+shift+o' })).toBe('theme')
  })

  it('edits a chat with Alt+T in a tab, where Ctrl+T opens another one', async () => {
    expect((await open(false)).findHotkey('alt+t', {})).toBe('editChat')
    expect((await open(true)).findHotkey('mod+t', {})).toBe('editChat')
  })

  it('uses every combination once', async () => {
    const { HOTKEYS, keysOf } = await open(false)
    const keys = HOTKEYS.map((h) => keysOf(h.id, {})).filter(Boolean)
    expect(new Set(keys).size).toBe(keys.length)
  })
})
