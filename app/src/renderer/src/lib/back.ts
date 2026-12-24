import { useStore } from '@/store'
import { mailBeside } from '@/store/selectors'
import type { AppState } from '@/store/types'
import { isPhone } from './screen'

/** True while something lies over the list of chats that a step back takes away. */
export function canStepBack(s: AppState): boolean {
  if (s.soloKey) return false
  return (
    !!s.sheet ||
    s.view !== 'inbox' ||
    !!s.activeKey ||
    mailBeside(s) ||
    !!s.lightbox ||
    s.paletteOpen ||
    !!s.dialog ||
    s.selected.length > 0
  )
}

/** One step back in a window that shows one thing at a time: a dialog, a panel, a page, the chat. */
export function stepBack(): boolean {
  const s = useStore.getState()
  if (s.closeOverlays()) return true
  if (s.selection) {
    s.setSelection(null)
    return true
  }
  if (s.panelOpen && s.activeKey && isPhone()) {
    useStore.setState({ panelOpen: false })
    return true
  }
  return s.closeInboxMail() || s.closeConversation()
}
