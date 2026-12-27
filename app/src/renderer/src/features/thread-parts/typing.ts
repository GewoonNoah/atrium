import type { EmojiData } from '@/lib/emoji'
import { exactShortcode } from '@/lib/emoji'

/** Puts text into the field the way typing does, so Undo (Ctrl+Z) keeps working. */
export function insertText(
  el: HTMLTextAreaElement,
  text: string,
  from?: number,
  to?: number,
): void {
  el.focus({ preventScroll: true })
  if (from !== undefined) el.setSelectionRange(from, to ?? from)
  if (document.execCommand('insertText', false, text)) return
  const start = el.selectionStart
  el.setRangeText(text, start, el.selectionEnd, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

/** The markers the core turns into formatting: *bold*, _italic_, ~strike~, `code` and ||hidden||. */
export const MARKERS: Record<string, string> = { b: '*', i: '_', x: '~', e: '`', hidden: '||' }

/** Wraps the selection in a marker, or takes it off again when it is already there. */
export function toggleMarker(el: HTMLTextAreaElement, marker: string): void {
  const { value, selectionStart: start, selectionEnd: end } = el
  const n = marker.length
  const inner = value.slice(start, end)
  const wrapped = value.slice(start - n, start) === marker && value.slice(end, end + n) === marker
  if (wrapped) {
    insertText(el, inner, start - n, end + n)
    el.setSelectionRange(start - n, end - n)
    return
  }
  insertText(el, marker + inner + marker)
  if (inner) el.setSelectionRange(start + n, end + n)
  else el.setSelectionRange(start + n, start + n)
}

export type Trigger =
  | { kind: 'mention'; from: number; query: string }
  | { kind: 'emoji'; from: number; query: string }
  | { kind: 'snippet'; from: number; query: string }

interface Allowed {
  mentions: boolean
  snippets: boolean
}

/** What the user is typing right before the caret that has a list of suggestions. */
export function findTrigger(text: string, caret: number, allowed: Allowed): Trigger | null {
  const before = text.slice(0, caret)
  if (allowed.snippets) {
    const m = /^\/([\w-]*)$/.exec(before)
    if (m) return { kind: 'snippet', from: 0, query: m[1] ?? '' }
  }
  const emoji = /(^|[\s(]):([a-z0-9_+-]{2,})$/i.exec(before)
  if (emoji) {
    const query = emoji[2] ?? ''
    return { kind: 'emoji', from: caret - query.length - 1, query }
  }
  if (allowed.mentions) {
    const m = /(^|\s)@([^\s@]*(?: [^\s@]*)?)$/.exec(before)
    if (m) {
      const query = m[2] ?? ''
      return { kind: 'mention', from: caret - query.length - 1, query }
    }
  }
  return null
}

/** ":smile:" typed in full becomes the emoji. Returns the new text and caret, or null. */
export function completeShortcode(
  data: EmojiData,
  text: string,
  caret: number,
): { text: string; caret: number } | null {
  const before = text.slice(0, caret)
  const m = /(^|[\s(]):([a-z0-9_+-]{2,}):$/i.exec(before)
  if (!m) return null
  const emoji = exactShortcode(data, m[2] ?? '')
  if (!emoji) return null
  const start = caret - (m[2]?.length ?? 0) - 2
  return { text: text.slice(0, start) + emoji + text.slice(caret), caret: start + emoji.length }
}
