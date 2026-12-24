import { useEffect } from 'react'
import { hotkeyActions } from '@/features/commands'
import { mailBack, onInboxMailKey, onMailKey } from '@/features/mail/keys'
import { askRow, pointedRow } from '@/features/messageActions'
import { comboOf, findHotkey } from '@/lib/hotkeys'
import { NARROW_QUERY } from '@/hooks/useNarrow'
import { hasMod, isMac, isTypingTarget } from '@/lib/keys'
import { visibleConversations } from '@/store/selectors'
import { useStore } from '@/store'

/** Keys that work while an overlay is open: they close or switch it, never act behind it. */
const ALWAYS = new Set([
  'palette',
  'theme',
  'settings',
  'zoomIn',
  'zoomOut',
  'zoomReset',
  'handsfree',
])

/** Only a held modifier makes a shortcut safe to use while typing. */
const hasModifier = (combo: string): boolean => /(^|\+)(mod|ctrl|alt)\+/.test(combo)

const textIn = (target: EventTarget | null): string =>
  target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement ? target.value : ''

function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return
  const s = useStore.getState()
  if (s.coreStatus !== 'ready') return
  const done = (): void => event.preventDefault()

  if (event.key === 'Escape') {
    const open = s.lightbox || s.paletteOpen || s.dialog
    if (s.view === 'mail' && !open) {
      // Mail is a place of its own: Esc goes back in it, never out of it.
      if (!event.repeat) mailBack()
      done()
    } else if (!open && document.activeElement?.matches('.timeline .msg:focus-visible')) {
      // Back from walking through the messages to where you write.
      hotkeyActions.reply(s)
      done()
    } else if (s.closeOverlays() || s.closeInboxMail()) done()
    else if (s.panelOpen && s.activeKey && window.matchMedia(NARROW_QUERY).matches) {
      // The details are a sheet in a narrow window; closing it does not change the saved choice.
      useStore.setState({ panelOpen: false })
      done()
    } else if (!event.repeat && !document.querySelector('[data-unsent]')) {
      // Text stays as a draft, but files and a recording would be gone with the chat.
      if (s.closeConversation()) done()
    }
    return
  }
  const raw = comboOf(event)
  if (!raw) return
  // Ctrl and plus can arrive as =, + or shift+plus depending on the layout.
  const combo = /^mod\+(shift\+)?(plus|=)$/.test(raw) ? 'mod+=' : raw
  const overlay = s.paletteOpen || !!s.dialog || !!s.lightbox
  const typing = isTypingTarget(event.target)

  if (s.view === 'mail' && !overlay && (!typing || hasModifier(combo))) {
    if (onMailKey(combo, event.target)) return done()
  }
  // Over a message the keys are about that message, also when a mail is marked in the list.
  if (!overlay && !pointedRow() && (!typing || hasModifier(combo)) && onInboxMailKey(combo))
    return done()
  const id = findHotkey(combo, s.prefs.hotkeys)
  if (id) {
    if (typing && !hasModifier(combo)) return
    if (overlay && !ALWAYS.has(id)) return
    if (!ALWAYS.has(id) && id !== 'mail' && s.view !== 'inbox') return
    const row = pointedRow()
    if (id.startsWith('msg') && !row) return
    // While writing, undo and (on a Mac) the start and end of the text keep their own meaning.
    const written = textIn(event.target) !== ''
    if (id === 'undo' && written) return
    if (isMac && (id === 'replyUp' || id === 'replyDown') && written && !s.replyTo) return
    done()
    if (id === 'reply' && row) askRow({ action: 'reply' })
    else hotkeyActions[id](s)
    return
  }

  if (hasMod(event) && /^[1-9]$/.test(event.key) && !overlay) {
    const target = visibleConversations(s, Date.now())[Number(event.key) - 1]
    if (!target) return
    done()
    s.openConversation(target.key)
    return
  }
  if (event.altKey || hasMod(event) || overlay || typing) return
  if (/^[1-8]$/.test(event.key) && s.view === 'inbox' && pointedRow()) {
    done()
    askRow({ action: 'like', emoji: Number(event.key) - 1 })
  } else if (event.key === '?') {
    done()
    s.openDialog({ type: 'shortcuts' })
  } else if (event.key === '/') {
    done()
    s.setPaletteOpen(true)
  } else if (s.view === 'inbox') {
    // Arrows move through the list, but only from the list or from nowhere; the timeline scrolls.
    const target = event.target instanceof HTMLElement ? event.target : null
    const inList = !target || target === document.body || !!target.closest('.inbox')
    const onButton = !!target?.closest('button, a')
    if (event.key === 'ArrowDown' && inList) {
      done()
      s.moveCursor(1)
    } else if (event.key === 'ArrowUp' && inList) {
      done()
      s.moveCursor(-1)
    } else if (event.key === 'Enter' && !onButton) {
      done()
      s.openCursor()
    }
  }
}

export function useShortcuts(): void {
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
