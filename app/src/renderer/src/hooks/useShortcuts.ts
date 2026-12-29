import { useEffect } from 'react'
import { focusComposer, goOnWriting, hotkeyActions, writeNext } from '@/features/commands'
import { mailBack, onInboxMailKey, onMailKey } from '@/features/mail/keys'
import { askRow, pointedRow } from '@/features/messageActions'
import { searchCalendar } from '@/lib/calendar'
import { comboOf, endLead, findHotkey, isLed, LEAD, markLead } from '@/lib/hotkeys'
import { NARROW_QUERY } from '@/hooks/useNarrow'
import { hasMod, isComposing, isMac, isTypingTarget } from '@/lib/keys'
import { mailOfRow } from '@/lib/mixed'
import { isOver, isSplit } from '@/lib/split'
import { isText, isWritingIn, markWriting } from '@/lib/writing'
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
  'lock',
  'split',
  'newWindow',
  'nextPane',
])

/** Keys that go somewhere or make something new, whatever page is open. */
const ANYWHERE = new Set([
  'mail',
  'calendar',
  'chats',
  'today',
  'nextEvent',
  'calls',
  'allFiles',
  'ask',
  'communities',
  'stats',
  'showGroups',
  'showArchived',
  'showDrafts',
  'showUnanswered',
  'newMail',
  'newEvent',
])

/** What the page behind a split screen does itself. The rest is about a page that is not on the screen. */
const BEHIND = new Set([...ALWAYS].filter((id) => id !== 'palette'))

/** Only a held modifier makes a shortcut safe to use while typing. */
const hasModifier = (combo: string): boolean => /(^|\+)(mod|ctrl|alt)\+/.test(combo)

/** Whether the field has text of its own to undo. The editor of a mail always keeps its undo. */
const hasText = (target: EventTarget | null): boolean =>
  target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement
    ? target.value !== ''
    : target instanceof HTMLElement && target.isContentEditable

/** Ctrl+C keeps its own meaning while text is selected, on the page or in a field. */
const hasSelection = (target: EventTarget | null): boolean =>
  target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement
    ? target.selectionStart !== target.selectionEnd
    : !!window.getSelection()?.toString()

export function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || isComposing(event)) return
  const s = useStore.getState()
  const writing = isWritingIn(s.activeKey) && s.view === 'inbox' && s.selected.length === 0
  if (s.coreStatus !== 'ready') return
  const done = (): void => event.preventDefault()
  const behind = isSplit() && !isOver(s.view)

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
      if (s.closeConversation() || s.leaveCommunity()) done()
    }
    return
  }
  const raw = comboOf(event)
  if (!raw) return
  // Ctrl and plus can arrive as =, + or shift+plus depending on the layout.
  const combo = /^mod\+(shift\+)?(plus|=)$/.test(raw) ? 'mod+=' : raw
  const overlay = s.paletteOpen || !!s.dialog || !!s.lightbox
  const typing = isTypingTarget(event.target)

  if (
    writing &&
    !behind &&
    !overlay &&
    !typing &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    if (isText(event.key, findHotkey(combo, s.prefs.hotkeys), !!pointedRow())) {
      // The key itself lands in the field that has the focus now. Without a field, such as during
      // a recording, it does nothing.
      if (!(event.target instanceof Element && event.target.closest('[role="menu"]')))
        focusComposer()
      return
    }
  }

  // "G" and then a letter goes to a page. Mail has places of its own after it.
  if (!behind && !overlay && !typing && !hasModifier(combo)) {
    if (isLed()) {
      endLead()
      const to = findHotkey(`${LEAD} ${combo}`, s.prefs.hotkeys)
      if (to) {
        // These two go back when you are there already, which is not what "go to" says.
        if (to !== s.view) hotkeyActions[to](s)
        return done()
      }
      // Half of a combination that does not exist must not archive a chat.
      if (s.view !== 'mail') return done()
    } else if (combo === LEAD && !event.repeat && !findHotkey(LEAD, s.prefs.hotkeys)) {
      markLead()
      if (s.view !== 'mail') return done()
    }
  }

  // Holding it down, as you do to clear text, must not throw away one mail after another.
  if (combo === 'backspace' && event.repeat && !typing) return
  if (!behind && s.view === 'mail' && !overlay && (!typing || hasModifier(combo))) {
    if (onMailKey(combo, event.target)) return done()
  }
  // Over a message the keys are about that message, also when a mail is marked in the list.
  if (
    !behind &&
    !overlay &&
    !pointedRow() &&
    (!typing || hasModifier(combo)) &&
    onInboxMailKey(combo)
  )
    return done()
  const id = findHotkey(combo, s.prefs.hotkeys)
  if (behind) {
    if (!id || !BEHIND.has(id)) return
    done()
    return hotkeyActions[id](s)
  }
  if (id) {
    if (typing && !hasModifier(combo)) return
    if (overlay && !ALWAYS.has(id)) return
    const anywhere = ALWAYS.has(id) || ANYWHERE.has(id)
    if (!anywhere && s.view !== 'inbox' && !(id === 'undo' && s.view === 'mail')) return
    const row = pointedRow()
    if (id.startsWith('msg') && !row) return
    if (id === 'msgCopyImage') {
      // Without a picture there it stays the copy of the browser.
      if (!hasSelection(event.target) && askRow({ action: 'copyImage' })) done()
      return
    }
    // While writing, undo and (on a Mac) the start and end of the text keep their own meaning.
    const written = hasText(event.target)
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
    goOnWriting(() => s.openConversation(target.key))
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
    if (s.view === 'calendar') searchCalendar()
    else s.setPaletteOpen(true)
  } else if (s.view === 'inbox') {
    // Arrows move through the list, but only from the list or from nowhere; the timeline scrolls.
    const target = event.target instanceof HTMLElement ? event.target : null
    const nowhere = !target || target === document.body
    const inList = nowhere ? !writing : !!target.closest('.inbox')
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
      if (s.cursorKey && !mailOfRow(s.cursorKey)) writeNext()
    }
  }
}

/** Follows whether the user is busy in the open chat or in the list. */
function onPlace(event: Event): void {
  if (!(event.target instanceof Element)) return
  if (event.target.closest('.inbox')) markWriting(null)
  else if (
    event.target.closest(event.type === 'focusin' ? '[data-composer]' : '.thread') &&
    // In a chat where you cannot write the letters stay shortcuts.
    document.querySelector('[data-composer]')
  )
    markWriting(useStore.getState().activeKey)
}

export function useShortcuts(): void {
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('focusin', onPlace)
    window.addEventListener('pointerdown', onPlace, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('focusin', onPlace)
      window.removeEventListener('pointerdown', onPlace, true)
    }
  }, [])
}
