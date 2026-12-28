import { formatShortcut, hasMod, isMac } from './keys'
import { isWebVersion } from './web'

export interface HotkeyDef {
  id: string
  label: string
  keys: string
  group: 'Move around' | 'Tidy up' | 'Write' | 'On a message' | 'App'
}

/**
 * Every shortcut the user can change. Single letters only work outside text fields. The ones on a
 * message are for the message you point at or walked to. Empty keys: off until someone sets them.
 */
export const HOTKEYS = [
  { id: 'palette', label: 'Search or run a command', keys: 'mod+k', group: 'Move around' },
  { id: 'find', label: 'Search in this chat', keys: 'mod+f', group: 'Move around' },
  { id: 'goDate', label: 'Go to a date in this chat', keys: 'mod+g', group: 'Move around' },
  { id: 'next', label: 'Next chat', keys: 'j', group: 'Move around' },
  { id: 'previous', label: 'Previous chat', keys: 'k', group: 'Move around' },
  { id: 'nextUnread', label: 'Next unread chat', keys: 'mod+shift+u', group: 'Move around' },
  { id: 'nextOpen', label: 'Open the next chat', keys: 'alt+arrowdown', group: 'Move around' },
  {
    id: 'previousOpen',
    label: 'Open the previous chat',
    keys: 'alt+arrowup',
    group: 'Move around',
  },
  { id: 'showAll', label: 'Show all chats', keys: 'alt+1', group: 'Move around' },
  { id: 'showUnread', label: 'Show unread chats', keys: 'alt+2', group: 'Move around' },
  { id: 'showLater', label: 'Show chats for later', keys: 'alt+3', group: 'Move around' },
  { id: 'showPeople', label: 'Show people', keys: 'alt+4', group: 'Move around' },
  { id: 'messages', label: 'Go to the messages', keys: 'alt+shift+arrowup', group: 'Move around' },
  {
    id: 'latest',
    label: 'Go to the latest message',
    keys: 'alt+shift+arrowdown',
    group: 'Move around',
  },
  { id: 'files', label: 'Photos, links and files', keys: 'mod+shift+f', group: 'Move around' },
  { id: 'back', label: 'Back', keys: 'alt+arrowleft', group: 'Move around' },
  { id: 'forward', label: 'Go forward', keys: 'alt+arrowright', group: 'Move around' },
  { id: 'mail', label: 'Mail', keys: 'mod+shift+m', group: 'Move around' },
  { id: 'calendar', label: 'Calendar', keys: 'mod+shift+a', group: 'Move around' },
  { id: 'newChat', label: 'New chat', keys: 'mod+n', group: 'Write' },
  { id: 'reply', label: 'Write a message', keys: 'r', group: 'Write' },
  { id: 'replyUp', label: 'Answer an older message', keys: 'mod+arrowup', group: 'Write' },
  { id: 'replyDown', label: 'Answer a newer message', keys: 'mod+arrowdown', group: 'Write' },
  { id: 'reactLast', label: 'Like the last message', keys: 'mod+shift+l', group: 'Write' },
  { id: 'copyLast', label: 'Copy the last message', keys: 'mod+shift+c', group: 'Write' },
  { id: 'emoji', label: 'Emoji, GIFs and stickers', keys: 'mod+shift+e', group: 'Write' },
  { id: 'sendLater', label: 'Send later', keys: 'mod+shift+enter', group: 'Write' },
  { id: 'broadcast', label: 'Send to several chats', keys: '', group: 'Write' },
  { id: 'attach', label: 'Attach a file', keys: 'mod+o', group: 'Write' },
  { id: 'voice', label: 'Record a voice message', keys: 'mod+shift+r', group: 'Write' },
  { id: 'select', label: 'Select chat', keys: 'x', group: 'Tidy up' },
  { id: 'archive', label: 'Archive', keys: 'e', group: 'Tidy up' },
  { id: 'later', label: 'Remind me later', keys: 'h', group: 'Tidy up' },
  { id: 'unread', label: 'Mark as unread', keys: 'u', group: 'Tidy up' },
  { id: 'pin', label: 'Pin or unpin', keys: 'p', group: 'Tidy up' },
  { id: 'mute', label: 'Mute or unmute', keys: 'm', group: 'Tidy up' },
  { id: 'low', label: 'Low priority', keys: 'y', group: 'Tidy up' },
  { id: 'labels', label: 'Labels', keys: 'l', group: 'Tidy up' },
  { id: 'merge', label: 'Merge with another contact', keys: 'mod+m', group: 'Tidy up' },
  { id: 'handsfree', label: 'Talk to Atrium', keys: 'mod+shift+space', group: 'App' },
  { id: 'rename', label: 'Rename', keys: '', group: 'Tidy up' },
  { id: 'archiveRead', label: 'Archive all read chats', keys: '', group: 'Tidy up' },
  { id: 'readAll', label: 'Mark everything as read', keys: '', group: 'Tidy up' },
  { id: 'undo', label: 'Undo the last action', keys: 'mod+z', group: 'Tidy up' },
  { id: 'msgReply', label: 'Reply', keys: 'mod+r', group: 'On a message' },
  { id: 'msgReact', label: 'Pick a reaction', keys: 'a', group: 'On a message' },
  { id: 'msgCopy', label: 'Copy text', keys: 'c', group: 'On a message' },
  { id: 'msgForward', label: 'Forward', keys: 'f', group: 'On a message' },
  { id: 'msgBookmark', label: 'Bookmark', keys: 'b', group: 'On a message' },
  { id: 'msgRemind', label: 'Remind me', keys: 'z', group: 'On a message' },
  { id: 'msgThread', label: 'Reply in thread', keys: 't', group: 'On a message' },
  { id: 'msgEdit', label: 'Edit', keys: 'i', group: 'On a message' },
  { id: 'msgSelect', label: 'Select', keys: 's', group: 'On a message' },
  { id: 'msgDelete', label: 'Delete', keys: 'delete', group: 'On a message' },
  { id: 'focus', label: 'Hide or show the inbox', keys: 'mod+\\', group: 'App' },
  { id: 'window', label: 'Open in own window', keys: '', group: 'App' },
  { id: 'split', label: 'Split screen', keys: 'mod+shift+s', group: 'App' },
  { id: 'newWindow', label: 'New window', keys: 'mod+shift+n', group: 'App' },
  { id: 'nextPane', label: 'Next page of the split screen', keys: 'mod+f6', group: 'App' },
  { id: 'incognito', label: 'Read privately', keys: 'mod+shift+i', group: 'App' },
  { id: 'panel', label: 'Show or hide details', keys: 'mod+i', group: 'App' },
  { id: 'bookmarks', label: 'Saved messages', keys: 'mod+shift+b', group: 'Move around' },
  { id: 'reminders', label: 'Reminders', keys: 'mod+shift+h', group: 'Move around' },
  { id: 'lock', label: 'Lock Atrium', keys: 'mod+alt+l', group: 'App' },
  { id: 'theme', label: 'Switch light and dark', keys: 'mod+shift+d', group: 'App' },
  { id: 'settings', label: 'Settings', keys: 'mod+,', group: 'App' },
  { id: 'zoomIn', label: 'Larger text', keys: 'mod+=', group: 'App' },
  { id: 'zoomOut', label: 'Smaller text', keys: 'mod+-', group: 'App' },
  { id: 'zoomReset', label: 'Normal text size', keys: 'mod+0', group: 'App' },
] as const satisfies readonly HotkeyDef[]

export type HotkeyId = (typeof HOTKEYS)[number]['id']

/** The ones to show: hands-free is not in the browser. */
export const hotkeysHere = HOTKEYS.filter((h) => !isWebVersion || h.id !== 'handsfree')

/** "mod+shift+k" for a key press, or null for a modifier on its own. */
export function comboOf(event: KeyboardEvent): string | null {
  // Option on a Mac writes another character (Option+1 is ¡), so there the key itself counts.
  const plain = isMac && event.altKey ? /^(?:Digit|Key)(\w)$/.exec(event.code ?? '')?.[1] : null
  const key = (plain ?? event.key).toLowerCase()
  if (['control', 'shift', 'alt', 'meta', 'dead', 'process'].includes(key)) return null
  const parts = [
    hasMod(event) && 'mod',
    isMac && event.ctrlKey && 'ctrl',
    event.altKey && 'alt',
    // Characters such as "?" already carry their shift.
    event.shiftKey && (key.length > 1 || /[a-z0-9]/.test(key) || hasMod(event)) && 'shift',
    key === ' ' ? 'space' : key === '+' ? 'plus' : key,
  ]
  return parts.filter(Boolean).join('+')
}

/** A tab of a browser keeps Ctrl+N and Ctrl+Shift+N for itself. Atrium in a window of its own does get it. */
const TAB_KEYS: Partial<Record<HotkeyId, string>> =
  isWebVersion && !globalThis.matchMedia?.('(display-mode: standalone)').matches
    ? { newChat: 'mod+shift+o', newWindow: '' }
    : {}

export function keysOf(id: HotkeyId, custom: Record<string, string>): string {
  return custom[id] ?? TAB_KEYS[id] ?? HOTKEYS.find((h) => h.id === id)?.keys ?? ''
}

export function findHotkey(combo: string, custom: Record<string, string>): HotkeyId | null {
  if (!combo) return null
  const on = HOTKEYS.filter((h) => keysOf(h.id, custom) === combo)
  // What somebody chose goes before a normal one: those differ between the app and a browser tab.
  return (on.find((h) => h.id in custom) ?? on[0])?.id ?? null
}

const NAMES: Record<string, string> = {
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  space: 'Space',
  plus: '+',
  enter: 'Enter',
  escape: 'Esc',
  delete: 'Del',
}

export function showCombo(combo: string): string {
  if (!combo) return ''
  return formatShortcut(
    combo.split('+').map((p) => NAMES[p] ?? (p.length === 1 ? p.toUpperCase() : p)),
  )
}

/** The same combination in the notation of Electron's global shortcuts. */
export function toAccelerator(combo: string): string {
  const map: Record<string, string> = {
    mod: 'CommandOrControl',
    ctrl: 'Control',
    alt: 'Alt',
    shift: 'Shift',
    space: 'Space',
    plus: 'Plus',
    arrowleft: 'Left',
    arrowright: 'Right',
    arrowup: 'Up',
    arrowdown: 'Down',
  }
  return combo
    .split('+')
    .map(
      (p) => map[p] ?? (p.length === 1 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1)),
    )
    .join('+')
}
