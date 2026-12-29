import { Check, Copy, ImagePlus, Link2, RotateCcw, Trash2 } from 'lucide-react'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Avatar } from '@/components/Avatar'
import { deriveAccent } from '@/lib/accent'
import {
  ACCENT_ICON,
  appIconSvg,
  iconHex,
  ORIGINAL_ICON,
  svgUrl,
  type IconStyle,
} from '@/lib/appIcon'
import {
  addChatPicture,
  chatPictures,
  isPictureId,
  keepChatPicture,
  loadChatPictures,
  onChatPictures,
  removeChatPicture,
} from '@/lib/chatPictures'
import { installedEmojiStyles, type EmojiStyle } from '@/lib/emojiStyle'
import { INBOX_WIDTH, readableFont, resolveScheme } from '@/lib/appearance'
import { colorOf, OWN_COLORS, schemeOf, withOwnColors, type OwnColor } from '@/lib/ownColors'
import {
  ACCENTS,
  accentHex,
  DEFAULT_ACCENT_HEX,
  INFARIS_ACCENT,
  OWN_FILLS,
  PALETTES,
  paletteFor,
  type Palette,
} from '@/lib/palette'
import { networkInfo } from '@/lib/networks'
import { defaultPrefs, type ChatBackground, type Prefs } from '@/lib/prefs'
import { formatClock } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { CalendarOptions } from '../calendar/CalendarOptions'
import { Group, Problem, Row, Segmented, Switch } from '../settings-parts/kit'
import {
  chooseAccent,
  chooseColor,
  chooseIconColor,
  chooseTheme,
  colorsKey,
  currentChoice,
  lookOfPrefs,
  moveBackground,
  resetLook,
  THEME_CHOICES,
  updatePrefs,
  type ThemeChoice,
} from './actions'
import { PhoneBarEditor, SideBarEditor } from './BarEditor'
import { decodeLook, encodeLook } from './lookCode'

const usePref = <K extends keyof Prefs>(key: K): Prefs[K] => useStore((s) => s.prefs[key])

/* ---------- Pickers ---------- */

interface RadiosProps<T extends string> {
  label: string
  value: T
  options: { value: T; label: string; art: ReactNode; style?: CSSProperties }[]
  onChange: (value: T) => void
  className: string
  itemClass: string
}

/** A group of pictures that works like radio buttons: one tab stop, arrow keys choose. */
function Radios<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
  itemClass,
}: RadiosProps<T>) {
  const box = useRef<HTMLDivElement>(null)
  const move = (event: KeyboardEvent): void => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const at = options.findIndex((o) => o.value === value)
    const next = options[(at + step + options.length) % options.length]
    if (!next) return
    onChange(next.value)
    const items = box.current?.querySelectorAll<HTMLElement>('[role="radio"]')
    items?.[options.indexOf(next)]?.focus()
  }
  return (
    <div className={className} role="radiogroup" aria-label={label} ref={box} onKeyDown={move}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={value === o.value ? 0 : -1}
          className={itemClass}
          style={o.style}
          onClick={() => onChange(o.value)}
        >
          {o.art}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  )
}

function swatchStyle(p: Palette, accent: string): CSSProperties {
  const t = p.tokens
  return {
    '--sw-bg': t.bg,
    '--sw-rail': t.rail,
    '--sw-bubble': t.bubble,
    '--sw-line': t.border,
    '--sw-accent': accent,
  } as CSSProperties
}

function Mini({ palette, accent }: { palette: Palette; accent: string }) {
  return (
    <span className="ap-sw" style={swatchStyle(palette, accent)} aria-hidden="true">
      <i className="sw-rail" />
      <i className="sw-a" />
      <i className="sw-b" />
      <i className="sw-me" />
    </span>
  )
}

function ThemePicker() {
  const choice = useStore((s) => currentChoice(s.prefs))
  const accent = usePref('accent')
  const hex = accentHex(accent) ?? DEFAULT_ACCENT_HEX
  const tones = useMemo(() => {
    const of = (id: string): { palette: Palette; accent: string } => {
      const palette = PALETTES[id] as Palette
      return { palette, accent: deriveAccent(hex, palette).accent }
    }
    return {
      light: of('light'),
      warm: of('warm'),
      dark: of('dark'),
      dim: of('dim'),
      black: of('black'),
      infaris: { ...of('infaris'), accent: INFARIS_ACCENT },
      'infaris-light': { ...of('infaris-light'), accent: INFARIS_ACCENT },
      zinc: { ...of('zinc'), accent: OWN_FILLS.zinc?.dark.accent ?? hex },
      'zinc-light': { ...of('zinc-light'), accent: OWN_FILLS.zinc?.light.accent ?? hex },
    }
  }, [hex])
  const art = (id: ThemeChoice): ReactNode => {
    if (id === 'system') {
      return (
        <span className="ap-split">
          <Mini {...tones.light} />
          <Mini {...tones.dark} />
        </span>
      )
    }
    return <Mini {...tones[id]} />
  }
  return (
    <Radios
      label="Theme"
      className="ap-tiles"
      itemClass="ap-tile"
      value={choice}
      onChange={chooseTheme}
      options={THEME_CHOICES.map(({ id, label }) => ({ value: id, label, art: art(id) }))}
    />
  )
}

/** The palette on the screen, with your own colours in it. */
function usePalette(): { palette: Palette; colors: Prefs['lightColors'] } {
  const scheme = resolveScheme(usePref('theme'))
  const light = usePref('lightVariant')
  const dark = usePref('darkVariant')
  const colors = useStore((s) => s.prefs[colorsKey(s.prefs)])
  return useMemo(
    () => ({
      palette: withOwnColors(paletteFor(scheme, scheme === 'dark' ? dark : light), colors),
      colors,
    }),
    [scheme, light, dark, colors],
  )
}

interface Dot {
  id: string
  label: string
  hex: string
  /** Shows while another one is chosen. */
  mark?: ReactNode
}

/** Colours to choose from, and one of your own. */
function ColorDots({
  label,
  value,
  dots,
  onChange,
}: {
  label: string
  value: string
  dots: readonly Dot[]
  onChange: (value: string) => void
}) {
  const { palette } = usePalette()
  const preset = dots.find((a) => a.id === value)
  const custom = preset ? null : accentHex(value)
  const [text, setText] = useState(custom ?? '')
  const [invalid, setInvalid] = useState(false)

  const onText = (value: string): void => {
    setText(value)
    const v = value.startsWith('#') ? value : `#${value}`
    const ok = /^#[0-9a-f]{6}$/i.test(v)
    setInvalid(value.length > 0 && !ok && value.replace('#', '').length >= 6)
    if (ok) onChange(v.toLowerCase())
  }
  const pickColour = (value: string): void => {
    setText(value)
    setInvalid(false)
    onChange(value)
  }
  const shown = (hex: string): string => deriveAccent(hex, palette).accent
  const onShown = (hex: string): string => deriveAccent(hex, palette).onAccent

  return (
    <div className="ap-dots" role="radiogroup" aria-label={label}>
      {dots.map((a) => (
        <button
          key={a.id}
          type="button"
          role="radio"
          aria-checked={value === a.id}
          aria-label={a.label}
          title={a.label}
          className="ap-dot"
          style={{ '--dot': shown(a.hex), '--on-dot': onShown(a.hex) } as CSSProperties}
          onClick={() => {
            setText('')
            setInvalid(false)
            onChange(a.id)
          }}
        >
          {value === a.id ? <Check size={15} strokeWidth={2.5} aria-hidden="true" /> : a.mark}
        </button>
      ))}
      <span className="ap-custom">
        <input
          type="color"
          aria-label="Pick your own colour"
          title="Your own colour"
          value={custom ?? shown(preset?.hex ?? DEFAULT_ACCENT_HEX)}
          data-chosen={custom ? 'true' : 'false'}
          onChange={(e) => pickColour(e.target.value)}
        />
        <input
          className="input"
          value={text}
          placeholder="#6d5bd0"
          maxLength={7}
          spellCheck={false}
          aria-label="Colour as hex code"
          aria-invalid={invalid}
          onChange={(e) => onText(e.target.value.trim())}
        />
      </span>
    </div>
  )
}

function AccentPicker() {
  return (
    <ColorDots
      label="Accent colour"
      value={usePref('accent')}
      dots={ACCENTS}
      onChange={chooseAccent}
    />
  )
}

const ICON_LABELS: Record<IconStyle, string> = {
  color: 'In colour',
  light: 'Light',
  dark: 'Dark',
}

function IconPicker() {
  const color = usePref('iconColor')
  const accent = usePref('accent')
  const style = usePref('iconStyle')
  const hex = iconHex(color, accent)
  const dots: Dot[] = [
    { id: ORIGINAL_ICON, label: 'Original', hex: iconHex(ORIGINAL_ICON, accent) },
    {
      id: ACCENT_ICON,
      label: 'Same as the accent colour',
      hex: iconHex(ACCENT_ICON, accent),
      mark: <Link2 size={14} aria-hidden="true" />,
    },
    // The original is teal already.
    ...ACCENTS.filter((a) => a.id !== 'teal'),
  ]
  return (
    <>
      <Radios
        label="Style of the app icon"
        className="ap-cards"
        itemClass="ap-tile"
        value={style in ICON_LABELS ? style : 'color'}
        onChange={(iconStyle) => updatePrefs({ iconStyle })}
        options={(Object.keys(ICON_LABELS) as IconStyle[]).map((id) => ({
          value: id,
          label: ICON_LABELS[id],
          art: (
            <span className="ap-art icon" aria-hidden="true">
              <img src={svgUrl(appIconSvg(hex, id))} width={44} height={44} alt="" />
            </span>
          ),
        }))}
      />
      <ColorDots
        label="Colour of the app icon"
        value={color}
        dots={dots}
        onChange={chooseIconColor}
      />
    </>
  )
}

/** Where the icon changes: that differs for each system. */
function iconHint(): string {
  if (isWebVersion)
    return 'On the tab of your browser, and in the app on your computer. An icon on a home screen stays as it is.'
  if (window.atrium?.platform === 'darwin')
    return 'In the Dock while Atrium is open. When it is closed, macOS shows the original.'
  return 'In the taskbar, next to the clock and on the shortcuts to Atrium.'
}

const COLOR_LABELS: Record<OwnColor, string> = {
  bg: 'Background',
  sidebar: 'Side bar',
  bubble: 'Messages of others',
  text: 'Text',
}

function ColorField({ name, own, shown }: { name: OwnColor; own?: string; shown: string }) {
  const [draft, setDraft] = useState<string | null>(null)
  const label = COLOR_LABELS[name]
  const full = (value: string): string => (value.startsWith('#') ? value : `#${value}`)
  const valid = (value: string): boolean => /^#[0-9a-f]{6}$/i.test(full(value))
  return (
    <div className="ap-colour" role="group" aria-label={label}>
      <input
        type="color"
        aria-label={`Pick a colour: ${label}`}
        value={own ?? shown}
        onChange={(e) => {
          setDraft(null)
          chooseColor(name, e.target.value)
        }}
      />
      <span className="ap-colour-name">{label}</span>
      <input
        className="input"
        value={draft ?? own ?? ''}
        placeholder={shown}
        maxLength={7}
        spellCheck={false}
        aria-label={`Hex code: ${label}`}
        aria-invalid={draft !== null && draft.replace('#', '').length >= 6 && !valid(draft)}
        onChange={(e) => {
          const value = e.target.value.trim()
          setDraft(value)
          if (!value) chooseColor(name, null)
          else if (valid(value)) chooseColor(name, full(value).toLowerCase())
        }}
        onBlur={() => setDraft(null)}
      />
      <button
        type="button"
        className="icon-btn"
        aria-label={`Back to the colour of the theme: ${label}`}
        title="Back to the colour of the theme"
        disabled={!own}
        onClick={() => {
          setDraft(null)
          chooseColor(name, null)
        }}
      >
        <RotateCcw size={14} aria-hidden="true" />
      </button>
    </div>
  )
}

function ColorPicker() {
  const { palette, colors } = usePalette()
  const other = colors.bg && schemeOf(colors.bg) !== palette.scheme
  return (
    <>
      <div className="ap-colours">
        {OWN_COLORS.map((name) => (
          <ColorField key={name} name={name} own={colors[name]} shown={colorOf(palette, name)} />
        ))}
      </div>
      {other && (
        <div className="ap-colour-note" role="status">
          <span>
            {palette.scheme === 'light'
              ? 'This background is too dark for a light theme, so it is shown lighter.'
              : 'This background is too light for a dark theme, so it is shown darker.'}
          </span>
          <button type="button" className="btn" onClick={moveBackground}>
            {palette.scheme === 'light' ? 'Use a dark theme' : 'Use a light theme'}
          </button>
        </div>
      )}
    </>
  )
}

/* ---------- Preview ---------- */

const SAMPLE_TIME = new Date(2026, 0, 14, 14, 32).getTime()

function Preview() {
  const compact = usePref('compact')
  usePref('clock')
  const time = formatClock(SAMPLE_TIME)
  const avatar = compact ? 28 : 40
  const rows = [
    {
      title: 'Sanne V.',
      text: 'I booked the table for seven',
      nets: ['whatsapp', 'telegram'],
      unread: 2,
      active: true,
    },
    {
      title: 'Design team',
      text: 'Final files are in the folder',
      nets: ['slack'],
      unread: 0,
      active: false,
    },
    { title: 'Mum', text: 'Call me when you are home', nets: ['signal'], unread: 0, active: false },
  ]
  return (
    <div className="ap-preview-wrap">
      <div className="ap-preview" aria-hidden="true" inert>
        <div className="ap-list">
          {rows.map((r) => (
            <div key={r.title} className={`row-wrap ${compact ? 'compact' : ''}`}>
              <div className={`row ${r.active ? 'active' : ''} ${r.unread ? 'unread' : ''}`}>
                <span className="row-face">
                  {r.unread > 0 && <span className="mail-dot" />}
                  <Avatar name={r.title} size={avatar} networks={compact ? undefined : r.nets} />
                </span>
                <span className="row-text">
                  <span className="row-line">
                    <span className="row-name truncate">{r.title}</span>
                    {compact && <span className="row-preview truncate">{r.text}</span>}
                    <span className="row-time">{time}</span>
                  </span>
                  {!compact && (
                    <span className="row-line">
                      <span className="row-preview truncate">{r.text}</span>
                      {r.unread > 0 && <span className="count">{r.unread}</span>}
                    </span>
                  )}
                </span>
              </div>
            </div>
          ))}
        </div>
        <div className="ap-chat">
          <div className="separator">
            <span>Today, {time}</span>
          </div>
          <div className="msg them first">
            <span className="msg-avatar" />
            <div className="msg-body">
              <div className="msg-line">
                <div className="msg-content">
                  <div className="bubble">
                    <span className="msg-text">Are we still on for tonight?</span>
                    <span className="bubble-foot">
                      <time className="bubble-time">{time}</time>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="msg them last">
            <span className="msg-avatar" />
            <div className="msg-body">
              <div className="msg-line">
                <span className="msg-face">
                  <Avatar name="Sanne V." size={28} />
                </span>
                <div className="msg-content">
                  <div className="bubble">
                    <span className="msg-text">
                      I booked the table for seven. They have a window seat.
                    </span>
                    <span className="bubble-foot">
                      <time className="bubble-time">{time}</time>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="msg me first last">
            <div className="msg-body">
              <div className="msg-line">
                <div className="msg-content">
                  <div className="bubble">
                    <span className="msg-text">Perfect, see you there</span>
                    <span className="bubble-foot">
                      <time className="bubble-time">{time}</time>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---------- Pieces of the page ---------- */

function CardArt({ kind }: { kind: string }) {
  return (
    <span className={`ap-art ${kind}`} aria-hidden="true">
      {(kind === 'bubbles' || kind === 'flat') && (
        <span className="ap-lines">
          <i className="ln" />
          <i className="ln mine" />
        </span>
      )}
    </span>
  )
}

function Corner({ radius }: { radius: string }) {
  return (
    <span className="ap-art" aria-hidden="true">
      <span className="corner" style={{ '--cr': radius } as CSSProperties} />
    </span>
  )
}

function FontArt({ family }: { family: string }) {
  return (
    <span className="ap-art font" aria-hidden="true" style={{ fontFamily: family }}>
      Aa
    </span>
  )
}

function EmojiPicker() {
  const chosen = usePref('emojiStyle')
  const [installed, setInstalled] = useState<EmojiStyle[]>([])
  useEffect(() => {
    let open = true
    void installedEmojiStyles().then((styles) => open && setInstalled(styles))
    return () => {
      open = false
    }
  }, [])
  const art = (family: string): ReactNode => (
    <span className="ap-art font emoji" aria-hidden="true" style={{ fontFamily: family }}>
      😂
    </span>
  )
  return (
    <Radios
      label="Emoji style"
      className="ap-cards"
      itemClass="ap-tile"
      // One that was chosen on another device can be missing here.
      value={installed.some((s) => s.id === chosen) ? chosen : 'system'}
      onChange={(emojiStyle) => updatePrefs({ emojiStyle })}
      options={[
        { value: 'system', label: 'System', art: art('sans-serif') },
        ...installed.map((s) => ({ value: s.id, label: s.label, art: art(`'${s.family}'`) })),
      ]}
    />
  )
}

/** The patterns and your own pictures, of which there can be several. */
function BackgroundPicker() {
  const chosen = usePref('chatBackground')
  const pictures = useSyncExternalStore(onChatPictures, chatPictures)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => void loadChatPictures(), [])

  const current = pictures.find((p) => p.id === chosen)
  // A picture that did not come in from another device yet: the chats are plain here.
  const value: ChatBackground = isPictureId(chosen) && !current ? 'none' : chosen
  const choose = (chatBackground: ChatBackground): void => updatePrefs({ chatBackground })
  const failed = (error: unknown): void =>
    useStore
      .getState()
      .showToast(error instanceof Error ? error.message : String(error), { tone: 'error' })

  const add = async (files: File[]): Promise<void> => {
    setBusy(true)
    let last: ChatBackground | null = null
    // One that cannot be read does not stop the others.
    for (const file of files) {
      try {
        last = await addChatPicture(file)
      } catch (error) {
        failed(error)
      }
    }
    if (last) choose(last)
    setBusy(false)
  }

  const remove = async (): Promise<void> => {
    if (!current) return
    choose('none')
    await removeChatPicture(current.id)
    useStore.getState().showToast('Picture removed.', {
      undo: () => void keepChatPicture(current).then(() => choose(current.id), failed),
    })
  }

  return (
    <>
      <Radios<ChatBackground>
        label="Chat background"
        className="ap-cards"
        itemClass="ap-tile"
        value={value}
        onChange={choose}
        options={[
          { value: 'none', label: 'Plain', art: <CardArt kind="none" /> },
          { value: 'dots', label: 'Dots', art: <CardArt kind="dots" /> },
          { value: 'lines', label: 'Lines', art: <CardArt kind="lines" /> },
          ...pictures.map((p, i) => ({
            value: p.id,
            label: `Picture ${i + 1}`,
            art: (
              <span
                className="ap-art photo"
                aria-hidden="true"
                style={{ backgroundImage: `url("${p.url}")` }}
              />
            ),
          })),
        ]}
      />
      <div className="ap-buttons">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <ImagePlus size={14} aria-hidden="true" /> Add pictures
        </button>
        {current && (
          <button type="button" className="btn" onClick={() => void remove()}>
            <Trash2 size={14} aria-hidden="true" /> Remove this picture
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        hidden
        onChange={(e) => {
          void add([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    </>
  )
}

function InboxWidth() {
  const width = usePref('inboxWidth')
  return (
    <div className="ap-range">
      <input
        type="range"
        aria-label="Inbox width"
        min={INBOX_WIDTH.min}
        max={INBOX_WIDTH.max}
        step={INBOX_WIDTH.step}
        value={width}
        onChange={(e) => updatePrefs({ inboxWidth: Number(e.target.value) })}
      />
      <output>{width} px</output>
    </div>
  )
}

function ShareLook() {
  const prefs = useStore((s) => s.prefs)
  const code = useMemo(() => encodeLook(prefs), [prefs])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const field = useId()

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      useStore.getState().showToast('Could not copy. Select the code and copy it yourself.', {
        tone: 'error',
      })
    }
  }

  const apply = (): void => {
    const result = decodeLook(draft)
    if (!result.ok) return setError(result.error)
    const before = lookOfPrefs(useStore.getState().prefs)
    updatePrefs(result.patch)
    window.atrium?.setTheme(useStore.getState().prefs.theme)
    setDraft('')
    setError('')
    useStore.getState().showToast('Look applied.', {
      undo: () => {
        updatePrefs(before)
        window.atrium?.setTheme(useStore.getState().prefs.theme)
      },
    })
  }

  return (
    <Row
      id="look-code"
      title="Share or import a look"
      hint="Copy your look as one line of text, or paste one from someone else."
      stacked
    >
      <div className="ap-code">
        <input
          className="input"
          readOnly
          value={code}
          aria-label="Your look code"
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" className="btn" onClick={() => void copy()}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <div className="ap-code">
        <input
          className="input"
          id={field}
          value={draft}
          placeholder="Paste a look code"
          spellCheck={false}
          aria-label="Look code to import"
          aria-invalid={!!error}
          onChange={(e) => {
            setDraft(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), apply())}
        />
        <button type="button" className="btn" disabled={!draft.trim()} onClick={apply}>
          Apply
        </button>
      </div>
      {error && <Problem text={error} />}
    </Row>
  )
}

const TEXT_SIZES = [
  { value: 'small', label: 'Small' },
  { value: 'normal', label: 'Default' },
  { value: 'large', label: 'Large' },
  { value: 'huge', label: 'Extra large' },
] as const

/** The networks that gave a photo of somebody, and the one that is chosen already. */
function PersonPhotos() {
  const value = usePref('personPhotos')
  const contacts = useStore((s) => s.contacts)
  const known = useStore((s) => s.networks)
  const options = useMemo(() => {
    const ids = new Set(value === 'auto' ? [] : [value])
    for (const c of Object.values(contacts))
      for (const i of c.identities) if (i.avatar_url) ids.add(i.network)
    return [...ids].map((id) => networkInfo(known, id)).sort((a, b) => a.name.localeCompare(b.name))
  }, [contacts, known, value])
  return (
    <select
      className="select"
      aria-label="Photo of merged people"
      value={value}
      onChange={(e) => updatePrefs({ personPhotos: e.target.value })}
    >
      <option value="auto">Automatic</option>
      {options.map((n) => (
        <option key={n.id} value={n.id}>
          {n.name}
        </option>
      ))}
    </select>
  )
}

/** The content of Settings > Appearance. Every change is live; nothing here needs a save button. */
export function AppearanceSettings() {
  const textSize = usePref('textSize')
  const compact = usePref('compact')
  const messageStyle = usePref('messageStyle')
  const bubbleWidth = usePref('bubbleWidth')
  const avatars = usePref('showAvatars')
  const bigEmoji = usePref('bigEmoji')
  const linkPreviews = usePref('linkPreviews')
  const corners = usePref('corners')
  const font = usePref('font')
  const logos = usePref('logoSize')
  const logoTone = usePref('logoTone')
  const accountPhotos = usePref('accountPhotos')
  const clock = usePref('clock')
  const side = usePref('panelSide')
  const isDefault = useStore(
    (s) => JSON.stringify(lookOfPrefs(s.prefs)) === JSON.stringify(lookOfPrefs(defaultPrefs)),
  )
  const dark = resolveScheme(usePref('theme')) === 'dark'
  const readable = readableFont()
  const fonts = [
    {
      value: 'inter' as const,
      label: 'Inter',
      art: <FontArt family="'Inter Variable', Inter, sans-serif" />,
    },
    { value: 'system' as const, label: 'System', art: <FontArt family="system-ui, sans-serif" /> },
    ...(readable
      ? [
          {
            value: 'readable' as const,
            label: readable,
            art: <FontArt family={`"${readable}", sans-serif`} />,
          },
        ]
      : []),
  ]
  const set =
    <K extends keyof Prefs>(key: K) =>
    (value: Prefs[K]) =>
      updatePrefs({ [key]: value } as Partial<Prefs>)

  return (
    <div className="ap">
      <Preview />

      <Group title="Colour">
        <Row id="theme" title="Theme" hint="System follows your computer, day and night." stacked>
          <ThemePicker />
        </Row>
        <Row
          id="accent"
          title="Accent colour"
          hint="Used for your messages, buttons and links. It is adjusted a little so text stays easy to read."
          stacked
        >
          <AccentPicker />
        </Row>
        <Row id="app-icon" title="App icon" hint={iconHint()} stacked>
          <IconPicker />
        </Row>
      </Group>

      <Group title="Size and layout">
        <Row id="text-size" title="Text size">
          <Segmented
            label="Text size"
            value={textSize}
            options={[...TEXT_SIZES]}
            onChange={set('textSize')}
          />
        </Row>
        <Row id="density" title="Density" hint="Compact fits more chats and messages on screen.">
          <Segmented
            label="Density"
            value={compact ? 'compact' : 'comfortable'}
            options={[
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]}
            onChange={(v) => updatePrefs({ compact: v === 'compact' })}
          />
        </Row>
        <Row id="inbox-width" title="Inbox width">
          <InboxWidth />
        </Row>
        <Row id="panel-side" title="Details panel" hint="Which side the contact details open on.">
          <Segmented
            label="Details panel side"
            value={side}
            options={[
              { value: 'right', label: 'Right' },
              { value: 'left', label: 'Left' },
            ]}
            onChange={set('panelSide')}
          />
        </Row>
      </Group>

      <Group
        title="Your own colours"
        summary="Background, side bar, messages and text"
        hint={
          dark
            ? 'For the dark theme; the light theme has its own. What you do not choose follows the background, and text stays easy to read.'
            : 'For the light theme; the dark theme has its own. What you do not choose follows the background, and text stays easy to read.'
        }
        fold
      >
        <div className="srow stacked" id="s-colours">
          <ColorPicker />
        </div>
      </Group>
      <Group title="Messages" summary="Style, width and background" fold>
        <Row id="message-style" title="Message style" stacked>
          <Radios
            label="Message style"
            className="ap-cards"
            itemClass="ap-tile"
            value={messageStyle}
            onChange={set('messageStyle')}
            options={[
              { value: 'bubbles', label: 'Bubbles', art: <CardArt kind="bubbles" /> },
              { value: 'flat', label: 'Plain lines', art: <CardArt kind="flat" /> },
            ]}
          />
        </Row>
        <Row id="bubble-width" title="Message width" hint="How wide a message may get.">
          <Segmented
            label="Message width"
            value={bubbleWidth}
            options={[
              { value: 'narrow', label: 'Narrow' },
              { value: 'normal', label: 'Normal' },
              { value: 'wide', label: 'Wide' },
            ]}
            onChange={set('bubbleWidth')}
          />
        </Row>
        <Row
          id="chat-bg"
          title="Chat background"
          hint="Add pictures of your own and switch between them. With an Atrium account they are on your other devices too."
          stacked
        >
          <BackgroundPicker />
        </Row>
        <Switch
          id="avatars"
          title="Show pictures in chats"
          hint="Next to messages from other people. The inbox always shows them."
          checked={avatars}
          onChange={set('showAvatars')}
        />
        <Row
          id="person-photos"
          title="Photo of merged people"
          hint="The network whose photo you see for someone on several networks. If they have none there, you see another. You can also choose for one person, in the details of the chat."
        >
          <PersonPhotos />
        </Row>
        <Switch
          id="big-emoji"
          title="Large emoji"
          hint="A message with only emoji shows them big."
          checked={bigEmoji}
          onChange={set('bigEmoji')}
        />
        <Switch
          id="link-previews"
          title="Previews of links"
          hint="A card with the title and picture under a message with a link. For a link you send, Atrium gets them from its site."
          checked={linkPreviews}
          onChange={set('linkPreviews')}
        />
      </Group>

      <Group title="Shape and type" summary="Corners, font, emoji and logos" fold>
        <Row id="corners" title="Corners" stacked>
          <Radios
            label="Corners"
            className="ap-cards"
            itemClass="ap-tile"
            value={corners}
            onChange={set('corners')}
            options={[
              { value: 'soft', label: 'Soft', art: <Corner radius="14px" /> },
              { value: 'square', label: 'Square', art: <Corner radius="1px" /> },
            ]}
          />
        </Row>
        <Row id="font" title="Font" stacked>
          <Radios
            label="Font"
            className="ap-cards"
            itemClass="ap-tile"
            value={font === 'readable' && !readable ? 'inter' : font}
            onChange={set('font')}
            options={fonts}
          />
        </Row>
        <Row
          id="emoji-style"
          title="Emoji style"
          hint="You can choose from the emoji fonts on this device. Install another one and it shows up here."
          stacked
        >
          <EmojiPicker />
        </Row>
        <Row id="logos" title="Network logos" hint="The small logos next to names.">
          <Segmented
            label="Network logos"
            value={logos}
            options={[
              { value: 'small', label: 'Small' },
              { value: 'normal', label: 'Normal' },
              { value: 'large', label: 'Large' },
            ]}
            onChange={set('logoSize')}
          />
        </Row>
        <Row
          id="logo-tone"
          title="Logo colours"
          hint="Quiet shows them in one colour, so names and faces stand out."
        >
          <Segmented
            label="Logo colours"
            value={logoTone}
            options={[
              { value: 'color', label: 'In colour' },
              { value: 'quiet', label: 'Quiet' },
            ]}
            onChange={set('logoTone')}
          />
        </Row>
        <Switch
          id="account-photos"
          title="Photos of your accounts"
          hint="With several accounts on a network, the side bar shows your profile photo on each instead of a letter."
          checked={accountPhotos}
          onChange={set('accountPhotos')}
        />
        <Row id="clock" title="Clock" hint="System uses the format of your computer.">
          <Segmented
            label="Clock"
            value={clock}
            options={[
              { value: 'system', label: 'System' },
              { value: '12', label: '12-hour' },
              { value: '24', label: '24-hour' },
            ]}
            onChange={set('clock')}
          />
        </Row>
      </Group>

      <Group
        title="Side bar"
        summary="Pages, order and networks"
        hint="Pick the pages, their order and the networks. The others are under More."
        fold
      >
        <div className="srow stacked" id="s-side-bar">
          <SideBarEditor />
        </div>
      </Group>
      <Group
        title="Bar at the bottom of a phone"
        summary="Up to four pages"
        hint="Pick up to four pages. The others are under More."
        fold
      >
        <div className="srow stacked" id="s-phone-bar">
          <PhoneBarEditor />
        </div>
      </Group>
      <Group title="Calendar" summary="Events, days and week" fold>
        <CalendarOptions />
      </Group>

      <Group title="Share" summary="Copy your look or use one from someone else" fold>
        <ShareLook />
      </Group>

      <div className="ap-foot">
        <button type="button" className="btn" disabled={isDefault} onClick={resetLook}>
          <RotateCcw size={14} aria-hidden="true" /> Reset to default
        </button>
      </div>
    </div>
  )
}
