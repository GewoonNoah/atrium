import { stretch } from './glide'
import { isBigEmoji } from './emoji'

/** What can be done to a message with one click, one gesture or one key. */
export const MESSAGE_ACTIONS = [
  'react',
  'reply',
  'thread',
  'forward',
  'copy',
  'bookmark',
  'remind',
  'edit',
  'select',
  'delete',
  't3',
] as const
export type MessageAction = (typeof MESSAGE_ACTIONS)[number]

/** What a double click or the middle mouse button can do. "like" gives your first reaction. */
export const MESSAGE_GESTURES = [
  'none',
  'reply',
  'like',
  'react',
  'copy',
  'forward',
  'bookmark',
  't3',
] as const
export type MessageGesture = (typeof MESSAGE_GESTURES)[number]

/** What can be done to a chat in the inbox. */
export const CHAT_ACTIONS = ['read', 'archive', 'pin', 'mute', 'later', 'window'] as const
export type ChatAction = (typeof CHAT_ACTIONS)[number]
export const CHAT_GESTURES = ['none', ...CHAT_ACTIONS] as const
export type ChatGesture = (typeof CHAT_GESTURES)[number]

export const MAX_REACTIONS = 8
export const HOVER_EMOJI = [0, 1, 3, 6] as const
/** More buttons than this hide the message they belong to. */
export const MAX_ROW_ACTIONS = 4

/**
 * Settings come from storage and from other computers, so they can hold anything. These keep what
 * is known, once, in the order in which it was chosen.
 */
export const known = <T extends string>(list: readonly unknown[], allowed: readonly T[]): T[] =>
  allowed.length === 0
    ? []
    : [...new Set(list)].filter((v): v is T => (allowed as readonly unknown[]).includes(v))

export const isOneEmoji = (text: string): boolean =>
  isBigEmoji(text) && [...new Intl.Segmenter().segment(text.trim())].length === 1

export const cleanReactions = (list: readonly unknown[]): string[] =>
  [...new Set(list)]
    .filter((v): v is string => typeof v === 'string' && isOneEmoji(v))
    .slice(0, MAX_REACTIONS)

/** Puts a value in the list or takes it out; the order of `all` stays. */
export const toggled = <T extends string>(list: readonly T[], value: T, all: readonly T[]): T[] =>
  all.filter((v) => (v === value ? !list.includes(v) : list.includes(v)))

/** Smileys as people type them. Only a whole word counts, so a link or a time stays as it is. */
const SMILEYS: Record<string, string> = {
  ':)': '🙂',
  ':-)': '🙂',
  ':D': '😄',
  ':-D': '😄',
  ';)': '😉',
  ';-)': '😉',
  ':(': '🙁',
  ':-(': '🙁',
  ":'(": '😢',
  ':P': '😛',
  ':p': '😛',
  ':-P': '😛',
  ':O': '😮',
  ':o': '😮',
  ':|': '😐',
  ':*': '😘',
  '<3': '❤️',
  '</3': '💔',
  xD: '😆',
  XD: '😆',
  '^^': '😊',
}

/** The space after a smiley turns it into an emoji. Returns the new text and caret, or null. */
export function completeSmiley(
  text: string,
  caret: number,
): { text: string; caret: number } | null {
  const m = /(^|\s)(\S{2,3})(\s)$/.exec(text.slice(0, caret))
  const emoji = m && Object.hasOwn(SMILEYS, m[2] ?? '') ? SMILEYS[m[2] ?? ''] : undefined
  if (!m || !emoji) return null
  const start = caret - (m[2]?.length ?? 0) - 1
  return {
    text: text.slice(0, start) + emoji + text.slice(caret - 1),
    caret: start + emoji.length + 1,
  }
}

export const SWIPE_AT = 60
/** How much further two fingers on a trackpad can pull something. */
const SWIPE_BEYOND = 36
const SWIPE_QUIET_MS = 160

export interface Swipe {
  /** Call for every wheel event. True when it belongs to a sideways swipe. */
  wheel: (dx: number, dy: number) => boolean
  stop: () => void
}

/**
 * Two fingers sideways on a trackpad arrive as wheel events, with more of them after the fingers
 * are gone. One gesture ends when nothing has come for a moment, and does its work at most once.
 */
export function createSwipe(
  onMove: (offset: number) => void,
  onDone: (direction: 'left' | 'right') => void,
): Swipe {
  let total = 0
  let state: 'idle' | 'sideways' | 'other' = 'idle'
  let timer: ReturnType<typeof setTimeout> | undefined
  const end = (): void => {
    if (state === 'sideways') {
      onMove(0)
      if (Math.abs(total) >= SWIPE_AT) onDone(total > 0 ? 'left' : 'right')
    }
    total = 0
    state = 'idle'
  }
  return {
    wheel(dx, dy) {
      // The first movement decides: scrolling the list never turns into a swipe halfway.
      if (state === 'idle') {
        if (dx === 0 && dy === 0) return false
        state = Math.abs(dx) > Math.abs(dy) * 1.5 ? 'sideways' : 'other'
      }
      clearTimeout(timer)
      timer = setTimeout(end, SWIPE_QUIET_MS)
      if (state !== 'sideways') return false
      total += dx
      const far = Math.abs(total)
      const shown = Math.min(SWIPE_AT, far) + stretch(far - SWIPE_AT, SWIPE_BEYOND)
      onMove(-Math.sign(total) * shown)
      return true
    },
    stop: () => clearTimeout(timer),
  }
}
