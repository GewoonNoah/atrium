import type { Language } from '@shared/languages'
import { uiLanguage } from './i18n'

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Regional_Indicator}|\s)+$/u

/** True for one to three emoji and nothing else; those are shown large. */
export function isBigEmoji(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 40 || /^[\d#*\s]+$/.test(trimmed)) return false
  if (!EMOJI_ONLY.test(trimmed)) return false
  const graphemes = [...new Intl.Segmenter().segment(trimmed.replace(/\s+/g, ''))]
  return graphemes.length <= 3
}

export interface EmojiEntry {
  emoji: string
  label: string
  tags: string[]
  group: number
  /** One variant per skin tone, light to dark; empty when the emoji has none. */
  skins: string[]
  codes: string[]
}

export interface EmojiGroup {
  key: string
  name: string
  /** An emoji that stands for the whole group. */
  icon: string
  entries: EmojiEntry[]
}

export interface EmojiData {
  groups: EmojiGroup[]
  all: EmojiEntry[]
}

const GROUP_ICONS: Record<string, string> = {
  'smileys-emotion': '😀',
  'people-body': '👋',
  'animals-nature': '🐻',
  'food-drink': '🍔',
  'travel-places': '✈️',
  activities: '⚽',
  objects: '💡',
  symbols: '❤️',
  flags: '🏁',
}

const TONES = ['1F3FB', '1F3FC', '1F3FD', '1F3FE', '1F3FF']

interface RawEmoji {
  hexcode: string
  label: string
  unicode: string
  group?: number
  tags?: string[]
  skins?: { hexcode: string; unicode: string }[]
}

/** The names, the words to search with and the groups, in the language of the interface. */
const NAMES: Record<Language, () => Promise<[{ default: unknown }, { default: unknown }]>> = {
  en: () =>
    Promise.all([
      import('emojibase-data/en/compact.json'),
      import('emojibase-data/en/messages.json'),
    ]),
  nl: () =>
    Promise.all([
      import('emojibase-data/nl/compact.json'),
      import('emojibase-data/nl/messages.json'),
    ]),
  de: () =>
    Promise.all([
      import('emojibase-data/de/compact.json'),
      import('emojibase-data/de/messages.json'),
    ]),
  fr: () =>
    Promise.all([
      import('emojibase-data/fr/compact.json'),
      import('emojibase-data/fr/messages.json'),
    ]),
  es: () =>
    Promise.all([
      import('emojibase-data/es/compact.json'),
      import('emojibase-data/es/messages.json'),
    ]),
}

let loading: Promise<EmojiData> | null = null

/** The emoji list is large, so it is a separate chunk that loads when a picker first opens. */
export function loadEmoji(): Promise<EmojiData> {
  loading ??= (async () => {
    const [[compact, messages], shortcodes] = await Promise.all([
      NAMES[uiLanguage](),
      import('emojibase-data/en/shortcodes/github.json'),
    ])
    const raw = compact.default as unknown as RawEmoji[]
    const names = shortcodes.default as unknown as Record<string, string | string[]>
    const groups = (
      messages.default as unknown as { groups: { key: string; message: string; order: number }[] }
    ).groups
      .filter((g) => g.key !== 'component')
      .map<EmojiGroup & { order: number }>((g) => ({
        key: g.key,
        name: (uiLanguage === 'en' ? g.message.replace(/&/g, 'and') : g.message).replace(
          /^./,
          (c) => c.toUpperCase(),
        ),
        icon: GROUP_ICONS[g.key] ?? '🙂',
        entries: [],
        order: g.order,
      }))
    const all: EmojiEntry[] = []
    for (const item of raw) {
      const group = groups.find((g) => g.order === item.group)
      if (!group) continue
      const skins = TONES.map((tone) => {
        const hit = item.skins?.find(
          (s) =>
            s.hexcode
              .split('-')
              .filter((p) => TONES.includes(p))
              .join() === tone,
        )
        return hit?.unicode ?? ''
      })
      const code = names[item.hexcode]
      const entry: EmojiEntry = {
        emoji: item.unicode,
        label: item.label,
        tags: item.tags ?? [],
        group: item.group ?? 0,
        skins: skins.every(Boolean) ? skins : [],
        codes: code === undefined ? [] : Array.isArray(code) ? code : [code],
      }
      group.entries.push(entry)
      all.push(entry)
    }
    return { groups, all }
  })().catch((error: unknown) => {
    loading = null
    throw error
  })
  return loading
}

const RECENT_KEY = 'atrium.emoji.recent'
const SKIN_KEY = 'atrium.emoji.skin'
const RECENT_MAX = 24

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export const recentEmoji = (): string[] => readJson<string[]>(RECENT_KEY, [])

export function rememberEmoji(emoji: string): void {
  const next = [emoji, ...recentEmoji().filter((e) => e !== emoji)].slice(0, RECENT_MAX)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // Recents are a convenience; losing them is fine.
  }
}

/** 0 is the default yellow, 1 to 5 are light to dark. */
export const skinTone = (): number => Math.min(5, Math.max(0, readJson<number>(SKIN_KEY, 0)))

export function setSkinTone(tone: number): void {
  try {
    localStorage.setItem(SKIN_KEY, JSON.stringify(tone))
  } catch {
    // Same as above.
  }
}

export const withSkin = (entry: EmojiEntry, tone: number): string =>
  tone > 0 && entry.skins.length === 5 ? (entry.skins[tone - 1] ?? entry.emoji) : entry.emoji

/** Entries that match every word of the query, best matches first. */
export function searchEmoji(data: EmojiData, query: string, limit = 120): EmojiEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const scored: { entry: EmojiEntry; score: number }[] = []
  for (const entry of data.all) {
    const label = entry.label.toLowerCase()
    const haystack = [label, ...entry.tags.map((t) => t.toLowerCase()), ...entry.codes]
    if (!words.every((w) => haystack.some((h) => h.includes(w)))) continue
    const first = words[0] ?? ''
    const score = entry.codes.some((c) => c === first)
      ? 0
      : label.startsWith(first) || entry.codes.some((c) => c.startsWith(first))
        ? 1
        : label.split(' ').some((w) => w.startsWith(first))
          ? 2
          : 3
    scored.push({ entry, score })
    if (scored.length > 600) break
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((s) => s.entry)
}

export interface Shortcode {
  code: string
  emoji: string
}

/** Emoji whose :name: starts with the prefix, for the autocomplete in the composer. */
export function shortcodesFor(data: EmojiData, prefix: string, limit = 8): Shortcode[] {
  const p = prefix.toLowerCase()
  const out: Shortcode[] = []
  for (const entry of data.all) {
    const code = entry.codes.find((c) => c.startsWith(p))
    if (code) out.push({ code, emoji: entry.emoji })
  }
  return out
    .sort((a, b) => a.code.length - b.code.length || a.code.localeCompare(b.code))
    .slice(0, limit)
}

export function exactShortcode(data: EmojiData, code: string): string | null {
  const c = code.toLowerCase()
  return data.all.find((entry) => entry.codes.includes(c))?.emoji ?? null
}
