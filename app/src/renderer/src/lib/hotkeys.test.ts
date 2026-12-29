import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HOTKEYS,
  allKeysOf,
  comboOf,
  findHotkey,
  keysOf,
  showCombo,
  toAccelerator,
} from './hotkeys'

const press = (key: string, mods: Partial<KeyboardEvent> = {}): KeyboardEvent =>
  ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  }) as KeyboardEvent

afterEach(() => vi.unstubAllGlobals())

describe('comboOf (Windows and Linux)', () => {
  it.each([
    [press('k', { ctrlKey: true }), 'mod+k'],
    [press('K', { ctrlKey: true, shiftKey: true }), 'mod+shift+k'],
    [press('j'), 'j'],
    [press('J'), 'j'],
    [press('ArrowLeft', { altKey: true }), 'alt+arrowleft'],
    [press(',', { ctrlKey: true }), 'mod+,'],
    [press(' '), 'space'],
    [press('+', { ctrlKey: true }), 'mod+plus'],
    [press('Escape'), 'escape'],
    [press('1', { shiftKey: true }), 'shift+1'],
  ])('%#', (event, combo) => {
    expect(comboOf(event)).toBe(combo)
  })

  it('does not add shift to characters that already carry it', () => {
    expect(comboOf(press('?', { shiftKey: true }))).toBe('?')
    expect(comboOf(press('!', { shiftKey: true }))).toBe('!')
  })

  it('ignores a modifier on its own', () => {
    for (const key of ['Control', 'Shift', 'Alt', 'Meta', 'Dead', 'Process']) {
      expect(comboOf(press(key, { ctrlKey: true }))).toBeNull()
    }
  })

  it('treats the Meta key as nothing on Windows', () => {
    expect(comboOf(press('k', { metaKey: true }))).toBe('k')
  })
})

describe('comboOf (macOS)', () => {
  it('uses Cmd as mod and keeps Ctrl apart', async () => {
    vi.resetModules()
    vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: '' })
    const mac = await import('./hotkeys')
    expect(mac.comboOf(press('k', { metaKey: true }))).toBe('mod+k')
    expect(mac.comboOf(press('k', { ctrlKey: true }))).toBe('ctrl+k')
    expect(mac.comboOf(press('d', { metaKey: true, shiftKey: true }))).toBe('mod+shift+d')
    // Option types another character there; the key itself counts.
    expect(mac.comboOf(press('¡', { altKey: true, code: 'Digit1' }))).toBe('alt+1')
    expect(mac.showCombo('mod+shift+d')).toBe('⌘⇧D')
    expect(mac.showCombo('alt+arrowleft')).toBe('⌥←')
  })
})

describe('keysOf and findHotkey', () => {
  it('falls back to the default', () => {
    expect(keysOf('palette', {})).toBe('mod+k')
  })

  it('an override replaces the default', () => {
    expect(keysOf('palette', { palette: 'mod+p' })).toBe('mod+p')
    expect(findHotkey('mod+p', { palette: 'mod+p' })).toBe('palette')
    expect(findHotkey('mod+k', { palette: 'mod+p' })).toBeNull()
  })

  it('finds every default', () => {
    // Some start without keys; you can give them some in the settings.
    for (const hotkey of HOTKEYS) {
      expect(findHotkey(hotkey.keys, {})).toBe(hotkey.keys ? hotkey.id : null)
    }
  })

  it('Ctrl+R replies and Ctrl+Shift+R records', () => {
    expect(findHotkey('mod+r', {})).toBe('msgReply')
    expect(findHotkey('mod+shift+r', {})).toBe('voice')
  })

  it('has two ways to the mail and the calendar, until somebody chose one', () => {
    expect(findHotkey('g a', {})).toBe('calendar')
    expect(findHotkey('mod+shift+a', {})).toBe('calendar')
    expect(allKeysOf('calendar', {})).toEqual(['mod+shift+a', 'g a'])
    expect(findHotkey('g a', { calendar: 'mod+j' })).toBeNull()
    expect(allKeysOf('calendar', { calendar: '' })).toEqual([])
  })

  it('returns null for an unknown combination', () => {
    expect(findHotkey('mod+q', {})).toBeNull()
    expect(findHotkey('', {})).toBeNull()
  })

  it('shows a conflict: two actions on the same keys resolve to the first', () => {
    // The settings screen has to refuse such a binding; this documents what the lookup does.
    expect(findHotkey('e', { next: 'e' })).toBe('next')
  })
})

describe('defaults', () => {
  it('has unique ids and unique key combinations', () => {
    const ids = HOTKEYS.map((h) => h.id)
    const keys = HOTKEYS.flatMap((h) => allKeysOf(h.id, {}))
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('writes every combination in lower case', () => {
    for (const hotkey of HOTKEYS) expect(hotkey.keys).toBe(hotkey.keys.toLowerCase())
  })
})

describe('showCombo', () => {
  it('writes keys for people (non-Mac)', () => {
    expect(showCombo('mod+k')).toBe('Ctrl+K')
    expect(showCombo('mod+shift+u')).toBe('Ctrl+Shift+U')
    expect(showCombo('alt+arrowright')).toBe('Alt+→')
    expect(showCombo('space')).toBe('Space')
    expect(showCombo('escape')).toBe('Esc')
    expect(showCombo('mod+plus')).toBe('Ctrl++')
    expect(showCombo('g a')).toBe('G A')
    expect(showCombo('g shift+m')).toBe('G Shift+M')
    expect(showCombo('')).toBe('')
  })
})

describe('toAccelerator', () => {
  it.each([
    ['mod+k', 'CommandOrControl+K'],
    ['mod+shift+i', 'CommandOrControl+Shift+I'],
    ['alt+arrowleft', 'Alt+Left'],
    ['ctrl+space', 'Control+Space'],
    ['mod+plus', 'CommandOrControl+Plus'],
    ['mod+,', 'CommandOrControl+,'],
    ['mod+f5', 'CommandOrControl+F5'],
    ['mod+enter', 'CommandOrControl+Enter'],
  ])('%s', (combo, accelerator) => {
    expect(toAccelerator(combo)).toBe(accelerator)
  })
})
