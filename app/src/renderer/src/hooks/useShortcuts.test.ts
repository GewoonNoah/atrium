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
const { onKeyDown } = await import('./useShortcuts')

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
