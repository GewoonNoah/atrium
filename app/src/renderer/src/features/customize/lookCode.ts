import { ICON_STYLES, isIconColor, ORIGINAL_ICON } from '@/lib/appIcon'
import { EMOJI_CHOICES } from '@/lib/emojiStyle'
import { cleanColors, type OwnColor, type OwnColors } from '@/lib/ownColors'
import { accentHex, DEFAULT_ACCENT } from '@/lib/palette'
import type { Prefs } from '@/lib/prefs'

/**
 * A look as one line of text, for sharing: "atrium-look-1 theme=dark dark=black accent=#7c3aed ...".
 * Only the words below are accepted, each with its own allowed values. Nothing from a code is ever
 * used as CSS or markup: a value either is in its list (or is a colour or a number) or the whole
 * code is refused.
 */
const PREFIX = 'atrium-look-1'
const MAX_LENGTH = 600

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
  emoji: EMOJI_CHOICES,
  avatars: ['on', 'off'],
  logos: ['small', 'normal', 'large'],
  tone: ['quiet', 'color'],
  iconstyle: ICON_STYLES,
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
  { word: 'emoji', pref: 'emojiStyle', out: (p) => p.emojiStyle, in: (v) => v },
  {
    word: 'avatars',
    pref: 'showAvatars',
    out: (p) => (p.showAvatars ? 'on' : 'off'),
    in: (v) => v === 'on',
  },
  { word: 'logos', pref: 'logoSize', out: (p) => p.logoSize, in: (v) => v },
  { word: 'tone', pref: 'logoTone', out: (p) => p.logoTone, in: (v) => v },
  { word: 'iconstyle', pref: 'iconStyle', out: (p) => p.iconStyle, in: (v) => v },
  { word: 'clock', pref: 'clock', out: (p) => p.clock, in: (v) => v },
  { word: 'panel', pref: 'panelSide', out: (p) => p.panelSide, in: (v) => v },
]

/** Colours of your own, only in the code when there are any. */
const COLORS: Record<string, { pref: 'lightColors' | 'darkColors'; name: OwnColor }> = {
  lightbg: { pref: 'lightColors', name: 'bg' },
  lightside: { pref: 'lightColors', name: 'sidebar' },
  lightbubble: { pref: 'lightColors', name: 'bubble' },
  lighttext: { pref: 'lightColors', name: 'text' },
  darkbg: { pref: 'darkColors', name: 'bg' },
  darkside: { pref: 'darkColors', name: 'sidebar' },
  darkbubble: { pref: 'darkColors', name: 'bubble' },
  darktext: { pref: 'darkColors', name: 'text' },
}

export const LOOK_KEYS = [
  ...FIELDS.map((f) => f.pref),
  'accent',
  'iconColor',
  'lightColors',
  'darkColors',
  'inboxWidth',
] as const satisfies readonly (keyof Prefs)[]

export function encodeLook(prefs: Prefs): string {
  // Your own picture as a background is only on your own devices, so it is not in the code.
  const words = FIELDS.map((f) => ({ word: f.word, value: f.out(prefs) }))
    .filter(({ word, value }) => (CHOICES[word] as readonly string[]).includes(value))
    // An older Atrium refuses a code with a word that it does not know.
    .filter(({ word, value }) => word !== 'emoji' || value !== 'system')
    .filter(({ word, value }) => word !== 'iconstyle' || value !== 'color')
    .map(({ word, value }) => `${word}=${value}`)
  const accent = accentHex(prefs.accent) ? prefs.accent : DEFAULT_ACCENT
  const icon =
    prefs.iconColor !== ORIGINAL_ICON && isIconColor(prefs.iconColor)
      ? [`icon=${prefs.iconColor}`]
      : []
  const colors = Object.entries(COLORS).flatMap(([word, { pref, name }]) => {
    const color = cleanColors(prefs[pref])[name]
    return color ? [`${word}=${color}`] : []
  })
  const inbox = `inbox=${Math.round(prefs.inboxWidth)}`
  return [PREFIX, ...words, `accent=${accent}`, ...icon, ...colors, inbox].join(' ')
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
  const own: Record<'lightColors' | 'darkColors', OwnColors> = { lightColors: {}, darkColors: {} }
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
    } else if (word === 'icon') {
      if (!isIconColor(value)) return { ok: false, error: 'The colour of the icon is not valid.' }
      patch.iconColor = value.startsWith('#') ? value.toLowerCase() : value
    } else if (Object.hasOwn(COLORS, word)) {
      const { pref, name } = COLORS[word] as (typeof COLORS)[string]
      const color = cleanColors({ [name]: value })[name]
      if (!color) return { ok: false, error: `“${value}” does not fit “${word}”.` }
      own[pref][name] = color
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
  // A theme comes with its colours, so those of the look before it do not stay.
  if (seen.has('light') || Object.keys(own.lightColors).length > 0)
    patch.lightColors = own.lightColors
  if (seen.has('dark') || Object.keys(own.darkColors).length > 0) patch.darkColors = own.darkColors
  return { ok: true, patch: patch as Partial<Prefs> }
}
