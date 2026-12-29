import original from '@/components/atrium.svg?raw'
import { fromOklch, mix, toOklch } from './colors'
import { accentHex } from './palette'
import { isWebVersion } from './web'

/**
 * The icon of Atrium itself in a colour of your own: in the taskbar, the Dock and next to the clock,
 * and on the tab of a browser. It is the logo with other colours, drawn here, because only a page
 * can draw an SVG.
 */
export const ICON_STYLES = ['color', 'light', 'dark'] as const
export type IconStyle = (typeof ICON_STYLES)[number]

/** The colours of the logo as it is. */
export const ORIGINAL_ICON = 'original'
/** Goes along with the accent colour. */
export const ACCENT_ICON = 'accent'

/** The green that the others in the logo are lighter and darker versions of. */
const BASE = '#058479'
const base = toOklch(BASE)
/** Sizes of a Windows icon, and of the picture next to the clock at every scale of the screen. */
const SIZES = [16, 24, 32, 48, 64, 128, 256]
const DOCK_SIZE = 512

/** The colour to draw in. Anything that is not a colour gives the original. */
export const iconHex = (color: string, accent: string): string =>
  accentHex(color === ACCENT_ICON ? accent : color) ?? BASE

export const isIconColor = (value: string): boolean =>
  value === ORIGINAL_ICON || value === ACCENT_ICON || accentHex(value) !== null

/**
 * The logo in this colour. Every colour in it keeps its place between light and dark, so the depth
 * of the drawing stays. The colour itself stays dark enough for the white arch on it.
 */
export function appIconSvg(hex: string, style: IconStyle): string {
  if (hex === BASE && style === 'color') return original
  const wanted = toOklch(hex)
  const l = Math.min(0.66, Math.max(0.32, wanted.l))
  const tint = (color: string): string => {
    const own = toOklch(color)
    return fromOklch({
      // The lightest and darkest parts move less, or they would end up white or black.
      l: own.l + (l - base.l) * (1 - Math.abs(own.l - base.l)),
      c: (own.c * wanted.c) / base.c,
      h: wanted.h + own.h - base.h,
    })
  }
  const body = tint(BASE)
  const own: Record<string, string> =
    style === 'light'
      ? {
          // The square of the icon, from top to bottom, and the glow in its corner.
          '#2bb5a5': '#ffffff',
          '#058479': mix('#ffffff', body, 0.04),
          '#043f3d': mix('#ffffff', body, 0.16),
          '#0b9d8e': mix('#ffffff', body, 0.1),
          white: body,
        }
      : style === 'dark'
        ? {
            '#2bb5a5': mix('#2a2d33', body, 0.16),
            '#058479': mix('#17191d', body, 0.1),
            '#043f3d': mix('#08090b', body, 0.06),
            '#0b9d8e': mix('#1d2025', body, 0.2),
          }
        : {}
  const arch = original.lastIndexOf('<path')
  const paint = (part: string): string =>
    part.replace(/#[0-9a-f]{6}\b/g, (color) => own[color] ?? tint(color))
  // The arch is the only white part that takes a colour; the others are light on the edge.
  return (
    paint(original.slice(0, arch)) +
    original.slice(arch).replace('fill="white"', `fill="${own.white ?? 'white'}"`)
  )
}

export const svgUrl = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`

async function pictures(svg: string, sizes: readonly number[]): Promise<Record<number, string>> {
  const out: Record<number, string> = {}
  for (const size of sizes) {
    const image = new Image()
    // With its own size, or the browser enlarges a small picture of it.
    image.src = svgUrl(svg.replace('<svg ', `<svg width="${size}" height="${size}" `))
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    canvas.getContext('2d')?.drawImage(image, 0, 0, size, size)
    out[size] = canvas.toDataURL('image/png')
  }
  return out
}

/** The addresses of the build, for going back to the original. */
const tabIcons = new Map<HTMLLinkElement, string>()

async function paintTab(svg: string | null, current: () => boolean): Promise<void> {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')]
  for (const link of links) if (!tabIcons.has(link)) tabIcons.set(link, link.href)
  // Safari does not take a drawing for its tabs.
  const png = svg && (await pictures(svg, [192]))[192]
  if (!current()) return
  for (const link of links) {
    const drawn = link.type === 'image/svg+xml' ? svg && svgUrl(svg) : png
    link.href = drawn || (tabIcons.get(link) ?? '')
  }
}

async function paintDesktop(svg: string | null, current: () => boolean): Promise<void> {
  const send = window.atrium?.setAppIcon
  if (!send) return
  if (!svg) return send(null)
  const mac = window.atrium?.platform === 'darwin'
  const drawn = await pictures(svg, mac ? [DOCK_SIZE] : SIZES)
  if (current()) send(drawn)
}

/** Dragging in a colour picker gives many colours in a second. */
const WAIT_MS = 150
let timer: ReturnType<typeof setTimeout> | undefined
let turn = 0

/** Gives Atrium this icon, wherever this device lets it choose one. */
export function paintAppIcon(hex: string, style: IconStyle): void {
  clearTimeout(timer)
  const mine = ++turn
  timer = setTimeout(() => {
    const svg = hex === BASE && style === 'color' ? null : appIconSvg(hex, style)
    const paint = isWebVersion ? paintTab : paintDesktop
    paint(svg, () => mine === turn).catch((error: unknown) =>
      console.warn('The icon could not be drawn:', error),
    )
  }, WAIT_MS)
}
