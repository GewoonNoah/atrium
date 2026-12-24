import { accentHex, DEFAULT_ACCENT } from '@/lib/palette'
import type { Prefs } from '@/lib/prefs'

/**
 * A look as one line of text, for sharing: "atrium-look-1 theme=dark dark=black accent=#7c3aed ...".
 * Only the words below are accepted, each with its own allowed values. Nothing from a code is ever
 * used as CSS or markup: a value either is in its list (or is a colour or a number) or the whole
 * code is refused.
 */
const PREFIX = 'atrium-look-1'
const MAX_LENGTH = 400

const CHOICES = {
  theme: ['system', 'light', 'dark'],
  light: ['default', 'warm', 'infaris', 'zinc'],
  dark: ['default', 'dim', 'black', 'infaris', 'zinc'],
  text: ['small', 'normal', 'large', 'huge'],
  density: ['comfortable', 'compact'],
  messages: ['bubbles', 'flat'],
  width: ['narrow', 'normal', 'wide'],
  corners: ['soft', 'square'],
  background: ['none', 'dots', 'lines'],
  font: ['inter', 'system', 'readable'],
  avatars: ['on', 'off'],
  logos: ['small', 'normal', 'large'],
  tone: ['quiet', 'color'],
  clock: ['system', '12', '24'],
  panel: ['right', 'left'],
} as const

type Word = keyof typeof CHOICES

/** The word, its preference and how to convert in both directions. */
const FIELDS: {
  word: Word
  pref: keyof Prefs
  out: (p: Prefs) => string
  in: (v: string) => unknown
}[] = [
  { word: 'theme', pref: 'theme', out: (p) => p.theme, in: (v) => v },
  { word: 'light', pref: 'lightVariant', out: (p) => p.lightVariant, in: (v) => v },
  { word: 'dark', pref: 'darkVariant', out: (p) => p.darkVariant, in: (v) => v },
  { word: 'text', pref: 'textSize', out: (p) => p.textSize, in: (v) => v },
  {
    word: 'density',
    pref: 'compact',
    out: (p) => (p.compact ? 'compact' : 'comfortable'),
    in: (v) => v === 'compact',
  },
  { word: 'messages', pref: 'messageStyle', out: (p) => p.messageStyle, in: (v) => v },
  { word: 'width', pref: 'bubbleWidth', out: (p) => p.bubbleWidth, in: (v) => v },
  { word: 'corners', pref: 'corners', out: (p) => p.corners, in: (v) => v },
  { word: 'background', pref: 'chatBackground', out: (p) => p.chatBackground, in: (v) => v },
  { word: 'font', pref: 'font', out: (p) => p.font, in: (v) => v },
  {
    word: 'avatars',
    pref: 'showAvatars',
    out: (p) => (p.showAvatars ? 'on' : 'off'),
    in: (v) => v === 'on',
  },
  { word: 'logos', pref: 'logoSize', out: (p) => p.logoSize, in: (v) => v },
  { word: 'tone', pref: 'logoTone', out: (p) => p.logoTone, in: (v) => v },
  { word: 'clock', pref: 'clock', out: (p) => p.clock, in: (v) => v },
  { word: 'panel', pref: 'panelSide', out: (p) => p.panelSide, in: (v) => v },
]

export const LOOK_KEYS = [
  ...FIELDS.map((f) => f.pref),
  'accent',
  'inboxWidth',
] as const satisfies readonly (keyof Prefs)[]

export function encodeLook(prefs: Prefs): string {
  // Your own picture as a background stays on this computer, so it is not in the code.
  const words = FIELDS.map((f) => ({ word: f.word, value: f.out(prefs) }))
    .filter(({ word, value }) => (CHOICES[word] as readonly string[]).includes(value))
    .map(({ word, value }) => `${word}=${value}`)
  const accent = accentHex(prefs.accent) ? prefs.accent : DEFAULT_ACCENT
  return [PREFIX, ...words, `accent=${accent}`, `inbox=${Math.round(prefs.inboxWidth)}`].join(' ')
}

export type Decoded = { ok: true; patch: Partial<Prefs> } | { ok: false; error: string }

export function decodeLook(code: string): Decoded {
  const text = code.trim()
  if (text.length > MAX_LENGTH) return { ok: false, error: 'This code is too long to be a look.' }
  const parts = text.split(/\s+/)
  if (parts[0] !== PREFIX) {
    return { ok: false, error: 'This is not an Atrium look. A code starts with atrium-look-1.' }
  }
  const patch: Record<string, unknown> = {}
  const seen = new Set<string>()
  for (const part of parts.slice(1)) {
    const match = /^([a-z]+)=([#a-zA-Z0-9-]{1,12})$/.exec(part)
    const word = match?.[1]
    const value = match?.[2]
    if (!word || !value) return { ok: false, error: `“${part.slice(0, 24)}” is not a setting.` }
    if (seen.has(word)) return { ok: false, error: `“${word}” appears twice.` }
    seen.add(word)
    if (word === 'accent') {
      if (!accentHex(value)) return { ok: false, error: 'The accent colour is not valid.' }
      patch.accent = value.startsWith('#') ? value.toLowerCase() : value
    } else if (word === 'inbox') {
      const n = Number(value)
      if (!Number.isInteger(n) || n < 280 || n > 460) {
        return { ok: false, error: 'The inbox width must be between 280 and 460.' }
      }
      patch.inboxWidth = n
    } else {
      const field = FIELDS.find((f) => f.word === word)
      const allowed = (CHOICES as Record<string, readonly string[]>)[word]
      if (!field || !allowed) return { ok: false, error: `“${word}” is not a setting.` }
      if (!allowed.includes(value))
        return { ok: false, error: `“${value}” does not fit “${word}”.` }
      patch[field.pref] = field.in(value)
    }
  }
  if (seen.size === 0) return { ok: false, error: 'This code has no settings.' }
  return { ok: true, patch: patch as Partial<Prefs> }
}
