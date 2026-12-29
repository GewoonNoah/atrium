import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/sound', () => ({ playSound: () => undefined, SOUNDS: [] }))
class Field {
  isContentEditable = false
  tagName = 'DIV'
  value = ''
  closest = (): null => null
}
class Input extends Field {
  override tagName = 'INPUT'
}
vi.stubGlobal('Element', Field)
vi.stubGlobal('HTMLElement', Field)
vi.stubGlobal('HTMLInputElement', Input)
vi.stubGlobal('HTMLTextAreaElement', class extends Field {})
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', Object.assign(globalThis, { atrium: {} }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true, querySelector: () => null, activeElement: null })
const { useStore } = await import('@/store')
const { useCalendar } = await import('@/store/calendar')
const { onKeyDown } = await import('./useShortcuts')
const { endLead } = await import('@/lib/hotkeys')

const get = useStore.getState
const undo = vi.fn()

/** Presses Ctrl+Z and tells whether Atrium took the key. */
function press(target: Field = new Field()): boolean {
  const preventDefault = vi.fn()
  onKeyDown({
    key: 'z',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target,
    preventDefault,
  } as unknown as KeyboardEvent)
  return preventDefault.mock.calls.length > 0
}

describe('undo on the mail screen', () => {
  beforeEach(() => {
    undo.mockClear()
    useStore.setState({ coreStatus: 'ready', view: 'mail', dialog: null, paletteOpen: false })
    get().showToast('Moved to the trash', { undo })
  })

  it('puts back the mail that was deleted last, once', () => {
    expect(press()).toBe(true)
    press()
    expect(undo).toHaveBeenCalledOnce()
    expect(get().toast?.text).toBe('Nothing to undo')
  })

  it('still works when the message has gone', () => {
    get().dismissToast()
    press()
    expect(undo).toHaveBeenCalledOnce()
  })

  it('is for the text while somebody writes', () => {
    const search = new Input()
    search.value = 'invoice'
    const editor = new Field()
    editor.isContentEditable = true
    expect(press(search)).toBe(false)
    expect(press(editor)).toBe(false)
    expect(undo).not.toHaveBeenCalled()
  })

  it('does nothing behind a dialog or on another page', () => {
    useStore.setState({ dialog: { type: 'shortcuts' } })
    press()
    useStore.setState({ dialog: null, view: 'settings' })
    press()
    expect(undo).not.toHaveBeenCalled()
  })
})

describe('G and then a letter', () => {
  const type = (key: string, target: Field = new Field()): boolean => {
    const preventDefault = vi.fn()
    onKeyDown({ key, target, preventDefault } as unknown as KeyboardEvent)
    return preventDefault.mock.calls.length > 0
  }
  beforeEach(() => {
    vi.useFakeTimers()
    endLead()
    useStore.setState({ coreStatus: 'ready', view: 'inbox', dialog: null, paletteOpen: false })
    return () => vi.useRealTimers()
  })

  it('opens a page, from the chats and from another page', () => {
    type('g')
    expect(type('a')).toBe(true)
    expect(get().view).toBe('calendar')
    type('g')
    type('d')
    expect(get().view).toBe('today')
    type('g')
    type('c')
    expect(get().view).toBe('inbox')
  })

  it('stays on the calendar when it is open already', () => {
    useStore.setState({ view: 'calendar' })
    type('g')
    type('a')
    expect(get().view).toBe('calendar')
  })

  it('forgets the G after a moment', () => {
    type('g')
    vi.advanceTimersByTime(2000)
    type('d')
    expect(get().view).toBe('inbox')
  })

  it('does nothing to a chat when the second letter has no page', () => {
    const move = vi.spyOn(get(), 'moveCursor')
    type('g')
    expect(type('k')).toBe(true)
    expect(move).not.toHaveBeenCalled()
  })

  it('is text in a field', () => {
    const field = new Input()
    expect(type('g', field)).toBe(false)
    expect(type('a', field)).toBe(false)
    expect(get().view).toBe('inbox')
  })
})

describe('Ctrl+C', () => {
  const copy = (row: object | null, selected = ''): { taken: boolean } => {
    vi.stubGlobal('getSelection', () => ({ toString: () => selected }))
    vi.stubGlobal('document', {
      ...document,
      activeElement: { closest: () => row, matches: () => false },
    })
    const preventDefault = vi.fn()
    onKeyDown({
      key: 'c',
      ctrlKey: true,
      target: new Field(),
      preventDefault,
    } as unknown as KeyboardEvent)
    return { taken: preventDefault.mock.calls.length > 0 }
  }
  const row = (does: boolean) => ({ dataset: { message: 'm1' }, dispatchEvent: vi.fn(() => !does) })
  beforeEach(() => {
    useStore.setState({ coreStatus: 'ready', view: 'inbox', dialog: null, paletteOpen: false })
  })

  it('copies the picture you point at', () => {
    expect(copy(row(true)).taken).toBe(true)
  })
  it('stays the copy of the browser without a picture, or with text selected', () => {
    expect(copy(row(false)).taken).toBe(false)
    expect(copy(null).taken).toBe(false)
    const picture = row(true)
    expect(copy(picture, 'some text').taken).toBe(false)
    expect(picture.dispatchEvent).not.toHaveBeenCalled()
  })
})

describe('/', () => {
  const slash = (): void =>
    onKeyDown({
      key: '/',
      target: new Field(),
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent)
  beforeEach(() => {
    endLead()
    useStore.setState({ coreStatus: 'ready', dialog: null, paletteOpen: false })
  })

  it('searches only the events on the calendar, and everything elsewhere', () => {
    useCalendar.setState({
      overview: { accounts: [{ id: 'a' }], calendars: [], from: 0, to: 1 } as never,
    })
    useStore.setState({ view: 'calendar' })
    slash()
    expect(get()).toMatchObject({
      paletteOpen: true,
      paletteChips: [{ key: 'in', value: 'calendar' }],
    })
    useStore.setState({ view: 'inbox', paletteOpen: false })
    slash()
    expect(get()).toMatchObject({ paletteOpen: true, paletteChips: [] })
  })

  it('searches everything while there is no calendar', () => {
    useCalendar.setState({ overview: null })
    useStore.setState({ view: 'calendar' })
    slash()
    expect(get()).toMatchObject({ paletteOpen: true, paletteChips: [] })
  })
})
