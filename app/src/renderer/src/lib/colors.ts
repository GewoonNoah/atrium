// Avatar colours are dark enough for white initials (AA, checked in theme.test.ts).
const AVATAR_COLORS = [
  '#C2543A',
  '#1F7F74',
  '#6D597A',
  '#8A6D0B',
  '#2F5D73',
  '#3A6E9E',
  '#A5566B',
  '#527A43',
]

function hash(seed: string): number {
  let h = 0
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) | 0
  return Math.abs(h)
}

export function avatarColor(seed: string): string {
  return AVATAR_COLORS[hash(seed) % AVATAR_COLORS.length] ?? '#3A6E9E'
}

export const avatarPalette = (): readonly string[] => AVATAR_COLORS

const LETTER = /[\p{L}\p{N}]/u
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u

/**
 * "Noor Visser | Halden" and "Noor Visser via LinkedIn" are Noor Visser. One word before the line is
 * no full name: "Halden | Support" and "Halden | Sales" have to stay apart.
 */
export function withoutCompany(name: string): string {
  const own = name.split(/\s+(?:[|•·]|via)\s+/i)[0]?.trim() ?? ''
  return own.includes(' ') ? own : name
}

/**
 * What stands in an avatar without a photo: the first letters of the first and last word, or for a
 * name of only emoji the first one, whole. Null when there is nothing to show, such as for a phone
 * number; the avatar then draws a person.
 */
export function initials(name: string): string | null {
  if (/^[\s+()\d.-]*$/.test(name)) return null
  const letters = withoutCompany(name)
    .split(/[\s._-]+/)
    .map((word) => LETTER.exec(word)?.[0])
    .filter((c) => c !== undefined)
  if (letters.length > 0) {
    return ((letters[0] ?? '') + (letters.length > 1 ? (letters.at(-1) ?? '') : '')).toUpperCase()
  }
  for (const { segment } of new Intl.Segmenter().segment(name))
    if (EMOJI.test(segment)) return segment
  return null
}

/* Colour maths: sRGB hex, WCAG contrast and OKLCH (used to keep accents readable). */

export type Rgb = readonly [number, number, number]

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** "#rgb" or "#rrggbb" (any case) to 0..255 channels; null when it is not a hex colour. */
export function parseHex(value: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())
  const hex = m?.[1]
  if (!hex) return null
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
  const n = Number.parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function toHex([r, g, b]: Rgb): string {
  const part = (v: number): string => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`
}

const toLinear = (v: number): number => {
  const c = v / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const fromLinear = (c: number): number =>
  255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)

export function luminance(hex: string): number {
  const rgb = parseHex(hex)
  if (!rgb) return 0
  return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2])
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** Mixes `b` into `a` in sRGB; t is the share of `b`. */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a) ?? [0, 0, 0]
  const y = parseHex(b) ?? [0, 0, 0]
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t])
}

export interface Oklch {
  l: number
  c: number
  h: number
}

export function toOklch(hex: string): Oklch {
  const rgb = parseHex(hex) ?? [0, 0, 0]
  const r = toLinear(rgb[0])
  const g = toLinear(rgb[1])
  const b = toLinear(rgb[2])
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const c = Math.hypot(a, bb)
  const h = c < 1e-4 ? 0 : ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360
  return { l: L, c, h }
}

function oklchToLinear({ l, c, h }: Oklch): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ]
}

const inGamut = (rgb: number[]): boolean => rgb.every((v) => v >= -0.0005 && v <= 1.0005)

/** OKLCH to hex. Colours outside sRGB lose chroma (never hue or lightness) until they fit. */
export function fromOklch(color: Oklch): string {
  let { c } = color
  let rgb = oklchToLinear({ ...color, c })
  for (let i = 0; i < 24 && !inGamut(rgb); i += 1) {
    c *= 0.93
    rgb = oklchToLinear({ ...color, c })
  }
  const [r, g, b] = rgb.map((v) => fromLinear(clamp(v, 0, 1))) as [number, number, number]
  return toHex([r, g, b])
}
