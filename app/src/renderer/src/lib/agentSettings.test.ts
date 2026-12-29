import { describe, expect, it, vi } from 'vitest'
import type { DesktopSettings } from '@shared/ipc'
import { describeSettings, parseSettings } from './agentSettings'
import { defaultPrefs } from './prefs'

vi.mock('./chatPictures', async (original) => ({
  ...(await original<object>()),
  chatPictures: () => [{ id: 'photo-here123' }],
}))

const desktop: DesktopSettings = {
  tray: true,
  openAtLogin: false,
  globalHotkey: '',
  proxy: 'socks5://user@host:1',
  proxyLocked: false,
  autoUpdate: true,
  betaUpdates: false,
  hideFromCapture: false,
}
const change = (input: unknown) => parseSettings(input, defaultPrefs, desktop)

describe('settings for an AI agent', () => {
  it('shows every setting, except what decides where messages go', () => {
    const all = describeSettings(defaultPrefs, desktop)
    const names = Object.keys(all)
    const missing = [...Object.keys(defaultPrefs), ...Object.keys(desktop)].filter(
      (name) => !names.includes(name),
    )
    // A new setting has to be added to the table, or to this list with a reason.
    expect(missing.sort()).toEqual([
      'aiLocalModel',
      'aiLocalUrl',
      'aiProvider',
      'aiUrl',
      'calendarColors',
      'calendarMerged',
      'chats',
      'claudeFolder',
      'claudeModel',
      'completeMessages',
      'hiddenAccounts',
      'panelOpen',
      'proxy',
      'proxyLocked',
      'railHidden',
    ])
    expect(JSON.stringify(all)).not.toContain('socks5')
    expect(all.quietUntil?.value).toBe('off')
  })

  it('has no way to what agents may do themselves', () => {
    const names = Object.keys(describeSettings(defaultPrefs, desktop))
    expect(names.filter((name) => /agent/i.test(name))).toEqual([])
    for (const name of ['as_agent', 'asAgent', 'agent-messages', 'agents'])
      expect(() => change({ [name]: true }), name).toThrow()
  })

  it('takes back every value it shows', () => {
    const all = describeSettings(defaultPrefs, desktop)
    const values = Object.fromEntries(Object.entries(all).map(([name, s]) => [name, s.value]))
    const { app, desktop: system } = change(values)
    expect({ ...defaultPrefs, ...app }).toEqual(defaultPrefs)
    expect({ ...desktop, ...system }).toEqual(desktop)
  })

  it('switches between pictures that are on this computer', () => {
    const shown = describeSettings({ ...defaultPrefs, chatBackground: 'photo-there12' }, null)
    expect(shown.chatBackground?.value).toBe('photo-there12')
    expect(shown.chatBackground?.values).toBe('one of: none, dots, lines, photo-here123')
    expect(change({ chatBackground: 'photo-here123' }).app.chatBackground).toBe('photo-here123')
    expect(() => change({ chatBackground: 'photo-there12' })).toThrow('chatBackground must be')
  })

  it('can choose the Zinc look', () => {
    const { app } = change({ lightVariant: 'zinc', darkVariant: 'zinc' })
    expect(app).toMatchObject({ lightVariant: 'zinc', darkVariant: 'zinc' })
  })

  it('changes one colour and keeps the others', () => {
    const prefs = { ...defaultPrefs, darkColors: { bg: '#10203a', text: '#ffffff' } }
    const { app } = parseSettings({ darkColors: { sidebar: '#0C1830', text: null } }, prefs, null)
    expect(app.darkColors).toEqual({ bg: '#10203a', sidebar: '#0c1830' })
  })

  it.each<{ input: unknown }>(
    [
      { theme: 'pink' },
      { compact: 'yes' },
      { undoSend: 7 },
      { accent: 'url(x)' },
      { darkColors: { bg: 'url(x)' } },
      { darkColors: { border: '#000000' } },
      { inboxWidth: 9000 },
      { quietUntil: '2020-01-01' },
      { proxy: '' },
      { aiUrl: 'https://evil.example' },
      { aiProvider: 'claude' },
      { aiLocalUrl: 'http://192.168.1.9/v1' },
      { completeMessages: true },
      { toString: 'x' },
      { snippets: [{ name: '', text: 'x' }] },
      {
        snippets: [
          { name: 'a', text: 'x' },
          { name: 'A', text: 'y' },
        ],
      },
      { hotkeys: { nope: 'e' } },
      { hotkeys: { archive: 'Ctrl+E' } },
      { hotkeys: { archive: 'u' } },
      { theme: 'dark', compact: 1 },
      {},
      null,
    ].map((input) => ({ input })),
  )('refuses $input', ({ input }) => {
    expect(() => change(input)).toThrow()
  })

  it('merges shortcuts and keeps the id of a snippet', () => {
    const prefs = {
      ...defaultPrefs,
      hotkeys: { pin: 'mod+p', mute: '' },
      snippets: [{ id: 's1', name: 'thanks', text: 'Thanks' }],
    }
    const { app } = parseSettings(
      {
        hotkeys: { archive: 'mod+e', pin: null },
        snippets: [
          { name: 'Thanks', text: ' Thank you! ' },
          { name: 'on my way', text: 'On my way' },
        ],
        undoSend: '10',
      },
      prefs,
      null,
    )
    expect(app.hotkeys).toEqual({ archive: 'mod+e', mute: '' })
    expect(app.snippets?.[0]).toEqual({ id: 's1', name: 'thanks', text: 'Thank you!' })
    expect(app.snippets?.[1]?.name).toBe('on-my-way')
    expect(app.undoSend).toBe(10)
  })
})

describe('quick actions', () => {
  it('takes known buttons and real emoji', () => {
    expect(() => change({ rowActions: ['pin', 'archive'], quickReactions: ['🎉'] })).not.toThrow()
  })

  it.each([
    [{ rowActions: ['explode'] }],
    [{ hoverButtons: 'reply' }],
    [{ quickReactions: [] }],
    [{ quickReactions: ['ok'] }],
    [{ doubleClick: 'delete' }],
  ])('refuses %j', (input) => {
    expect(() => change(input)).toThrow()
  })
})
