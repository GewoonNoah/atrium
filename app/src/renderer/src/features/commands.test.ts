import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'

vi.stubGlobal('location', { search: '' })
const { hotkeyActions } = await import('./commands')

describe('the shortcut to merge', () => {
  const press = (keys: Pick<AppState, 'cursorKey' | 'activeKey'>) => {
    const openDialog = vi.fn()
    hotkeyActions.merge({ ...keys, openDialog } as unknown as AppState)
    return openDialog
  }

  it('is about the marked chat, not the open one', () => {
    expect(press({ cursorKey: 'c:p2', activeKey: 'c:p1' })).toHaveBeenCalledWith({
      type: 'merge',
      key: 'c:p2',
    })
  })
  it('does nothing in a group', () => {
    expect(press({ cursorKey: null, activeKey: 'chat:g1' })).not.toHaveBeenCalled()
  })
})
