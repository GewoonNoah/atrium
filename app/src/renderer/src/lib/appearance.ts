import { deriveAccent } from './accent'
import { ICON_STYLES, iconHex, paintAppIcon, type IconStyle } from './appIcon'
import {
  chatPictureUrl,
  isPictureId,
  loadChatPictures,
  onChatPictures,
  type PictureId,
} from './chatPictures'
import { EMOJI_CHOICES, type EmojiChoice } from './emojiStyle'
import { cleanColors, withOwnColors, type OwnColors } from './ownColors'
import {
  accentHex,
  DEFAULT_ACCENT,
  DEFAULT_ACCENT_HEX,
  OWN_FILLS,
  paletteFor,
  type Scheme,
  type Variant,
} from './palette'
import {
  type BubbleWidth,
  type ChatBackground,
  type ClockFormat,
  type CornerStyle,
  type FontChoice,
  type LogoSize,
  type LogoTone,
  type MessageStyle,
  type PanelSide,
  type Prefs,
  type TextSize,
} from './prefs'
import { setClockFormat } from './time'

export const INBOX_WIDTH = { min: 280, max: 460, step: 10, normal: 340 } as const

/** The look after every stored value has been checked. Nothing here can break the page. */
export interface Look {
  scheme: Scheme
  variant: Variant
  accent: string
  /** The icon of the app, as "#rrggbb". */
  icon: string
  iconStyle: IconStyle
  /** Your own colours for this scheme. */
  colors: OwnColors
  density: 'comfortable' | 'compact'
  textSize: TextSize
  messageStyle: MessageStyle
  bubbleWidth: BubbleWidth
  corners: CornerStyle
  chatBackground: ChatBackground
  font: FontChoice
  emojiStyle: EmojiChoice
  avatars: boolean
  logos: LogoSize
  logoTone: LogoTone
  clock: ClockFormat
  inboxWidth: number
  panelSide: PanelSide
}

/** Light or dark for a theme choice; "system" asks the OS. */
export function resolveScheme(mode: string): Scheme {
  if (mode === 'light' || mode === 'dark') return mode
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback

/** Fonts made for easier reading, used only when they are already installed. */
const READABLE_FONTS = ['OpenDyslexic', 'Atkinson Hyperlegible', 'Lexend'] as const

let readable: string | null | undefined

/** The first readable font installed on this computer, or null. */
export function readableFont(): string | null {
  if (readable !== undefined) return readable
  readable = null
  try {
    const ctx = document.createElement('canvas').getContext('2d')
    if (ctx) {
      const width = (family: string): number => {
        ctx.font = `64px ${family}`
        return ctx.measureText('Hamburgefonstiv 0123 wmil').width
      }
      const mono = width('monospace')
      const serif = width('serif')
      readable =
        READABLE_FONTS.find((name) => {
          const w = width(`"${name}", monospace`)
          const v = width(`"${name}", serif`)
          return w !== mono || v !== serif
        }) ?? null
    }
  } catch {
    readable = null
  }
  return readable
}

export function lookOf(prefs: Partial<Prefs>): Look {
  const scheme = resolveScheme(pick(prefs.theme, ['system', 'light', 'dark'], 'system'))
  const light = pick(prefs.lightVariant, ['default', 'warm', 'infaris', 'zinc'], 'default')
  const dark = pick(prefs.darkVariant, ['default', 'dim', 'black', 'infaris', 'zinc'], 'default')
  const width = Number(prefs.inboxWidth)
  const font = pick(prefs.font, ['inter', 'system', 'readable'], 'inter')
  const accent = accentHex(String(prefs.accent ?? '')) ? String(prefs.accent) : DEFAULT_ACCENT
  return {
    scheme,
    variant: scheme === 'light' ? light : dark,
    accent,
    icon: iconHex(String(prefs.iconColor ?? ''), accent),
    iconStyle: pick(prefs.iconStyle, ICON_STYLES, 'color'),
    colors: cleanColors(scheme === 'light' ? prefs.lightColors : prefs.darkColors),
    density: prefs.compact === true ? 'compact' : 'comfortable',
    textSize: pick(prefs.textSize, ['small', 'normal', 'large', 'huge'], 'normal'),
    messageStyle: pick(prefs.messageStyle, ['bubbles', 'flat'], 'bubbles'),
    bubbleWidth: pick(prefs.bubbleWidth, ['narrow', 'normal', 'wide'], 'normal'),
    corners: pick(prefs.corners, ['soft', 'square'], 'soft'),
    chatBackground: isPictureId(prefs.chatBackground)
      ? prefs.chatBackground
      : pick(prefs.chatBackground, ['none', 'dots', 'lines'], 'none'),
    font: font === 'readable' && !readableFont() ? 'inter' : font,
    emojiStyle: pick(prefs.emojiStyle, EMOJI_CHOICES, 'system'),
    avatars: prefs.showAvatars !== false,
    logos: pick(prefs.logoSize, ['small', 'normal', 'large'], 'normal'),
    logoTone: pick(prefs.logoTone, ['quiet', 'color'], 'color'),
    clock: pick(prefs.clock, ['system', '12', '24'], 'system'),
    inboxWidth: Number.isFinite(width)
      ? Math.min(INBOX_WIDTH.max, Math.max(INBOX_WIDTH.min, Math.round(width)))
      : INBOX_WIDTH.normal,
    panelSide: pick(prefs.panelSide, ['right', 'left'], 'right'),
  }
}

let applied: Look | null = null
let latest: Prefs | null = null
const clockListeners = new Set<() => void>()

/** Runs when the clock format changed, so screens that show times can draw them again. */
export function onClockChange(listener: () => void): () => void {
  clockListeners.add(listener)
  return () => clockListeners.delete(listener)
}

/** The preferences last given to applyAppearance. */
export const appliedPrefs = (): Prefs | null => latest

function paintPicture(id: PictureId): void {
  const root = document.documentElement
  const url = chatPictureUrl(id)
  if (url) root.style.setProperty('--chat-photo', `url("${url}")`)
  root.setAttribute('data-chat-bg', url ? 'photo' : 'none')
}

// The one that is on can come from another device after the setting did.
onChatPictures(() => {
  if (isPictureId(applied?.chatBackground)) paintPicture(applied.chatBackground)
})

/** A picture comes from the database. As long as it is on another device only, the chat is plain. */
async function paintChat(background: ChatBackground): Promise<void> {
  const root = document.documentElement
  if (!isPictureId(background)) {
    root.setAttribute('data-chat-bg', background)
    root.style.removeProperty('--chat-photo')
    return
  }
  if (!chatPictureUrl(background)) await loadChatPictures()
  // Something else was chosen in the meantime.
  if (applied?.chatBackground === background) paintPicture(background)
}

/**
 * Puts the look on <html> as attributes and variables. Cheap and idempotent: only what changed
 * since the last call is touched, and no React component rerenders because of it.
 */
export function applyAppearance(prefs: Prefs): Look {
  latest = prefs
  const look = lookOf(prefs)
  const root = document.documentElement
  const before = applied
  applied = look

  const set = (name: string, value: string): void => {
    if (root.getAttribute(`data-${name}`) !== value) root.setAttribute(`data-${name}`, value)
  }
  set('theme', look.scheme)
  set('variant', look.variant)
  set('density', look.density)
  set('text-size', look.textSize)
  set('message-style', look.messageStyle)
  set('bubble-width', look.bubbleWidth)
  set('corners', look.corners)
  if (before?.chatBackground !== look.chatBackground) void paintChat(look.chatBackground)
  set('font', look.font)
  set('emoji-style', look.emojiStyle)
  set('avatars', look.avatars ? 'on' : 'off')
  set('logos', look.logos)
  set('logo-tone', look.logoTone)
  set('panel-side', look.panelSide)
  if (look.inboxWidth === INBOX_WIDTH.normal) root.removeAttribute('data-inbox-width')
  else set('inbox-width', 'custom')
  root.style.setProperty('--inbox-width', `${look.inboxWidth}px`)

  if (!before || before.font !== look.font) {
    const family = look.font === 'readable' ? readableFont() : null
    if (family)
      root.style.setProperty(
        '--font-sans',
        `"${family}", 'Inter Variable', system-ui, sans-serif, var(--font-emoji)`,
      )
    else root.style.removeProperty('--font-sans')
  }

  if (
    !before ||
    before.accent !== look.accent ||
    before.scheme !== look.scheme ||
    before.variant !== look.variant ||
    JSON.stringify(before.colors) !== JSON.stringify(look.colors)
  ) {
    const base = paletteFor(look.scheme, look.variant)
    const palette = withOwnColors(base, look.colors)
    // Without colours of your own the values of tokens.css count.
    for (const name of [...Object.keys(base.tokens), 'raised']) {
      const value = palette === base ? undefined : palette.tokens[name]
      if (value) root.style.setProperty(`--${name}`, value)
      else root.style.removeProperty(`--${name}`)
    }
    const { bg, soft } = palette.tokens
    // Not in an older desktop shell or in the browser.
    if (bg && soft) window.atrium?.setWindowColors?.({ page: bg, symbols: soft })
    const tokens = deriveAccent(accentHex(look.accent) ?? DEFAULT_ACCENT_HEX, palette)
    // The colour that belongs to a look is used as it is there.
    const own = OWN_FILLS[look.variant]
    const fill = own?.accent === look.accent ? own[look.scheme] : tokens
    root.style.setProperty('--accent', fill.accent)
    root.style.setProperty('--accent-hover', fill.hover)
    root.style.setProperty('--accent-soft', tokens.soft)
    root.style.setProperty('--on-accent', tokens.onAccent)
    root.style.setProperty('--on-accent-soft', tokens.onAccentSoft)
    root.style.setProperty('--link', tokens.link)
  }

  if (!before || before.icon !== look.icon || before.iconStyle !== look.iconStyle)
    paintAppIcon(look.icon, look.iconStyle)

  if (!before || before.clock !== look.clock) {
    setClockFormat(look.clock)
    if (before) clockListeners.forEach((l) => l())
  }
  return look
}
