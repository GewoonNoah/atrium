/** What somebody typed in the command bar, and what that asks from chats, mail and calendars. */

import { addDays } from './time'
import { parseWhen } from './when'

export type FilterKey = 'from' | 'in' | 'has' | 'before' | 'after'
export interface Chip {
  key: FilterKey
  value: string
}

/** The values of `in:` that are a place of their own instead of a chat or a network. */
export const IN_MAIL = 'mail'
export const IN_CALENDAR = 'calendar'

const HAS_ALIASES: Record<string, string> = {
  photo: 'photo',
  photos: 'photo',
  image: 'photo',
  images: 'photo',
  video: 'video',
  videos: 'video',
  audio: 'audio',
  voice: 'audio',
  file: 'file',
  files: 'file',
  link: 'link',
  links: 'link',
  url: 'link',
}

const pad = (n: number): string => String(n).padStart(2, '0')
export const isoDay = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Turns "yesterday" or "2026-03-01" into a date the core understands, or null. */
export function dateValue(input: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input
  const now = Date.now()
  const words: Record<string, number> = {
    today: 0,
    yesterday: 1,
    week: 7,
    month: 30,
    year: 365,
  }
  const at = words[input.toLowerCase()]
  if (at !== undefined) return isoDay(addDays(now, -at))
  const parsed = parseWhen(input, addDays(now, -400))
  return parsed && parsed < now ? isoDay(parsed) : null
}

function validChip(key: FilterKey, raw: string): Chip | null {
  const value = raw.replace(/^"|"$/g, '').trim()
  if (!value) return null
  if (key === 'has') {
    const kind = HAS_ALIASES[value.toLowerCase()]
    return kind ? { key, value: kind } : null
  }
  if (key === 'before' || key === 'after') {
    const date = dateValue(value)
    return date ? { key, value: date } : null
  }
  return { key, value }
}

/** Moves finished `from:sanne ` words out of the text and into chips. */
export function absorb(text: string, chips: Chip[]): { text: string; chips: Chip[] } {
  let out = text
  const next = [...chips]
  for (;;) {
    const m = /(^|\s)(from|in|has|before|after):("[^"]+"|[^\s"]+)\s/i.exec(out)
    if (!m) break
    const chip = validChip(m[2]?.toLowerCase() as FilterKey, m[3] ?? '')
    if (!chip) break
    next.push(chip)
    out = out.slice(0, m.index) + m[1] + out.slice(m.index + m[0].length)
  }
  return { text: next.length === chips.length ? text : out.trimStart(), chips: next }
}

const quoted = (value: string): string => (/\s/.test(value) ? `"${value}"` : value)

export function buildQuery(chips: Chip[], text: string): string {
  return [...chips.map((c) => `${c.key}:${quoted(c.value)}`), text.trim()].filter(Boolean).join(' ')
}

/** The start of a day here, or undefined for a day that is not there. */
const dayStart = (day: string | undefined): number | undefined => {
  const at = day ? new Date(`${day}T00:00`).getTime() : NaN
  return Number.isNaN(at) ? undefined : at
}

export interface Asked {
  /** For the chats; null when the search is not about them. */
  chats: string | null
  /** For the mail, in the filters that the mail search has. */
  mail: string | null
  events: { q: string; from?: number; to?: number } | null
}

/** Splits a search over the places. A filter that a place does not know leaves that place out. */
export function placesOf(typed: Chip[], typedText: string): Asked {
  // Also a filter that is still being typed counts, as it does in the core.
  const { chips, text } = absorb(`${typedText.trim()} `, typed)
  const words = text.trim()
  const inside = chips.filter((c) => c.key === 'in').map((c) => c.value.toLowerCase())
  const rest = chips.filter((c) => c.key !== 'in')
  const place = [IN_MAIL, IN_CALENDAR].find((p) => inside.includes(p))
  const open = (p: string): boolean => (inside.length === 0 ? !place : place === p)

  const mail = open(IN_MAIL) && rest.every((c) => c.key !== 'has' || c.value === 'file')
  const events = open(IN_CALENDAR) && rest.every((c) => c.key === 'before' || c.key === 'after')
  const last = (key: FilterKey): string | undefined =>
    rest.filter((c) => c.key === key).at(-1)?.value
  return {
    chats: place ? null : buildQuery(typed, typedText),
    mail: mail ? buildQuery(rest, words) : null,
    events: events
      ? { q: words, from: dayStart(last('after')), to: dayStart(last('before')) }
      : null,
  }
}
