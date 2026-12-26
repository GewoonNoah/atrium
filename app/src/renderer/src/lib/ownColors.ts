import { contrast, fromOklch, luminance, mix, parseHex, toOklch, type Oklch } from './colors'
import type { Palette, Scheme } from './palette'

/** The colours of a theme that somebody can choose. The others follow from these. */
export const OWN_COLORS = ['bg', 'sidebar', 'bubble', 'text'] as const
export type OwnColor = (typeof OWN_COLORS)[number]
export type OwnColors = Partial<Record<OwnColor, string>>

/** AA for body text, with a little room for rounding. */
const AA = 4.55
/** How dark a light theme and how light a dark one can be, so that text and buttons still show. */
const LIGHT_FROM = 0.86
const DARK_TO = 0.34

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** Only real colours, always in the same order. Settings can come from another computer. */
export function cleanColors(value: unknown): OwnColors {
  const out: OwnColors = {}
  if (typeof value !== 'object' || value === null) return out
  for (const name of OWN_COLORS) {
    const color = (value as Record<string, unknown>)[name]
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) out[name] = color.toLowerCase()
  }
  return out
}

export const hasColors = (colors: OwnColors): boolean => OWN_COLORS.some((name) => colors[name])

/** The scheme that a background belongs to. */
export const schemeOf = (color: string): Scheme => (toOklch(color).l < 0.6 ? 'dark' : 'light')

/** The background closest to `color` that text can be read on in this scheme. */
export function fitSurface(color: string, scheme: Scheme): string {
  const c = toOklch(color)
  const l = scheme === 'dark' ? Math.min(c.l, DARK_TO) : Math.max(c.l, LIGHT_FROM)
  return l === c.l ? color : fromOklch({ ...c, l })
}

/** The colour with this hue that has the luminance `wanted`. */
function withLuminance(color: Oklch, wanted: number): string {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 16; i += 1) {
    const l = (lo + hi) / 2
    if (luminance(fromOklch({ ...color, l })) < wanted) lo = l
    else hi = l
  }
  return fromOklch({ ...color, l: (lo + hi) / 2 })
}

/** Gives `token` the same step from `to` as it has from `from`, in the hue of `to`. */
function follow(token: string, from: string, to: string): string {
  const step = (luminance(token) + 0.05) / (luminance(from) + 0.05)
  const wanted = clamp(step * (luminance(to) + 0.05) - 0.05, 0, 1)
  const own = toOklch(token)
  const base = toOklch(to)
  const c = Math.max(0, base.c + own.c - toOklch(from).c)
  return withLuminance({ l: 0, c, h: base.c > 0.004 ? base.h : own.h }, wanted)
}

/** Moves the lightness of a text colour until it can be read on every surface. */
function readable(color: string, on: string[], scheme: Scheme): string {
  const c = toOklch(color)
  let out = color
  for (let i = 0; i < 100 && !on.every((s) => contrast(out, s) >= AA); i += 1) {
    c.l = clamp(c.l + (scheme === 'dark' ? 0.01 : -0.01), 0, 1)
    out = fromOklch(c)
  }
  return out
}

/** A palette with the colours that somebody chose, and everything around them adjusted to those. */
export function withOwnColors(base: Palette, colors: OwnColors): Palette {
  if (!hasColors(colors)) return base
  const { scheme } = base
  const old = base.tokens as Record<string, string> & { bg: string; rail: string; text: string }
  const t: Record<string, string> = { ...old }
  const bg = colors.bg ? fitSurface(colors.bg, scheme) : old.bg
  if (colors.bg) {
    t.bg = bg
    for (const name of [
      'rail',
      'rail-active',
      'field',
      'hover',
      'bubble',
      'border',
      'border-strong',
    ])
      t[name] = follow(old[name] as string, old.bg, bg)
  }
  if (colors.sidebar) {
    t.rail = fitSurface(colors.sidebar, scheme)
    t['rail-active'] = follow(old['rail-active'] as string, old.rail, t.rail)
  }
  if (colors.bubble) t.bubble = fitSurface(colors.bubble, scheme)
  // The message field and menus of Zinc have a colour of their own (styles/zinc.css).
  if (base.variant === 'zinc')
    t.raised = scheme === 'dark' ? follow('#111111', '#000000', bg) : (t['rail-active'] as string)

  const surfaces = ['bg', 'rail', 'rail-active', 'field', 'hover', 'bubble', 'raised']
    .map((name) => t[name])
    .filter((v) => v !== undefined)
  const ink = (color: string, on = surfaces): string => readable(color, on, scheme)
  t.text = ink(colors.text ?? old.text)
  t.soft = ink(colors.text ? mix(t.text, bg, 0.2) : (old.soft as string))
  t.muted = ink(colors.text ? mix(t.text, bg, 0.36) : (old.muted as string))
  if (colors.bg) t['danger-soft'] = mix(bg, old.danger as string, scheme === 'dark' ? 0.14 : 0.07)
  t.danger = ink(old.danger as string, [...surfaces, t['danger-soft'] as string])
  t.warn = ink(old.warn as string)
  t.ok = ink(old.ok as string)
  return { ...base, tokens: t }
}

/** The colour that a choice has now, for the pickers. */
export const colorOf = (palette: Palette, name: OwnColor): string => {
  const color = palette.tokens[name === 'sidebar' ? 'rail' : name]
  return color && parseHex(color) ? color : '#808080'
}
