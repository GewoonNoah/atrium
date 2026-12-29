import { posix } from 'node:path'
import { desktopEntry } from './autostart'

type Env = Record<string, string | undefined>

/** Desktops where Chromium finds the keyring by itself. */
const KNOWN = /gnome|unity|cinnamon|xfce|pantheon|deepin|ukui|kde|budgie/i

/**
 * Which keyring Chromium has to use, or null to let it choose. It only looks at the name of the
 * desktop. Window managers such as Hyprland and Sway are not on its list, and then it keeps secrets
 * with a fixed key although a keyring is running, which Atrium refuses.
 */
export function passwordStore(env: Env, argv: readonly string[]): string | null {
  if (argv.some((arg) => arg.startsWith('--password-store'))) return null
  if (KNOWN.test(`${env.XDG_CURRENT_DESKTOP ?? ''}:${env.DESKTOP_SESSION ?? ''}`)) return null
  return 'gnome-libsecret'
}

/** Window managers that place, move and close the windows themselves. */
const TILING =
  /^(hyprland|sway|swayfx|i3|niri|river|qtile|bspwm|awesome|dwm|dwl|xmonad|herbstluftwm|leftwm|mangowc)$/i

/** Whether the system does all that a title bar is for, so that one in Atrium is only an empty strip. */
export function managesWindows(platform: string, env: Env): boolean {
  if (platform !== 'linux') return false
  return (env.XDG_CURRENT_DESKTOP ?? '').split(':').some((name) => TILING.test(name))
}

/** Says that Atrium wrote the entry, and so may change it. */
const MARK = 'X-Atrium-Entry=AppImage'
/** On a copy of the entry of the .deb, which is only there for an icon in other colours. */
const ICON_MARK = 'X-Atrium-Entry=Icon'
/** The name of the entry in the .deb too, and what the window calls itself. */
export const ENTRY_NAME = 'atrium-app'

/** What finds Atrium in the menu besides its name. The .deb has the same. */
const KEYWORDS = 'chat;messages;messenger;mail;email;inbox;'

/** For these Atrium is under Open with. The .deb has the same list, in electron-builder.yml. */
const FILE_TYPES = [
  ...['png', 'jpeg', 'gif', 'webp'].map((t) => `image/${t}`),
  ...['mp4', 'webm', 'quicktime'].map((t) => `video/${t}`),
  'application/pdf',
]

export function menuEntry(image: string, icon: string): string {
  return desktopEntry(image, ['%U'])
    .replace('"%%U"', '%U')
    .replace('X-GNOME-Autostart-enabled=true\n', '')
    .replace(
      'Terminal=false\n',
      `Icon=${icon}\nTerminal=false\nCategories=Network;InstantMessaging;Chat;Email;\nKeywords=${KEYWORDS}\n` +
        `MimeType=${[...FILE_TYPES, 'x-scheme-handler/mailto'].join(';')};\nStartupWMClass=${ENTRY_NAME}\n${MARK}\n`,
    )
}

export function entryPlaces(env: Env, home: string): { entry: string; icon: string } {
  const data =
    env.XDG_DATA_HOME && posix.isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : posix.join(home, '.local/share')
  return {
    entry: posix.join(data, 'applications', `${ENTRY_NAME}.desktop`),
    icon: posix.join(data, 'icons/hicolor/256x256/apps', `${ENTRY_NAME}.png`),
  }
}

/**
 * Whether to write the menu entry. Not when somebody else made one, and not when a person threw it
 * away after Atrium had made it.
 */
export function writesEntry(facts: {
  current: string | null
  wanted: string
  installed: boolean
  madeBefore: boolean
}): boolean {
  // A copy of an entry that is gone together with the .deb starts nothing.
  const left = facts.current?.includes(ICON_MARK) && !facts.installed
  if (facts.current !== null)
    return left || (facts.current.includes(MARK) && facts.current !== facts.wanted)
  return !facts.installed && !facts.madeBefore
}

/** The folders where packages put their menu entries, the most important one first. */
export function systemEntries(env: Env, home: string): string[] {
  const dirs = (env.XDG_DATA_DIRS ?? '').split(':').filter((dir) => posix.isAbsolute(dir))
  const { entry } = entryPlaces(env, home)
  return [...new Set([...dirs, '/usr/local/share', '/usr/share'])]
    .map((dir) => posix.join(dir, 'applications', `${ENTRY_NAME}.desktop`))
    .filter((path) => path !== entry)
}

/** The entry with these values in its main group; the rest stays as it is, in the same order. */
function withValues(entry: string, values: Record<string, string>): string {
  const lines = entry.replace(/\r/g, '').trimEnd().split('\n')
  const start = lines.indexOf('[Desktop Entry]') + 1
  for (const [key, value] of Object.entries(values)) {
    const next = lines.findIndex((line, i) => i >= start && line.startsWith('['))
    let end = next < 0 ? lines.length : next
    while (end > start && !lines[end - 1]) end--
    const at = lines.findIndex((line, i) => i >= start && i < end && line.startsWith(`${key}=`))
    lines.splice(at < 0 ? end : at, at < 0 ? 0 : 1, `${key}=${value}`)
  }
  return [...lines, ''].join('\n')
}

/**
 * The menu entry of the user for an icon in other colours, or null for none. Desktops remember an
 * icon by its name, so a new picture in the same file does not show: the entry has to name another
 * file. The entry of a .deb belongs to the system, but one of the user with the same name goes first.
 */
export function dressedEntry(facts: {
  current: string | null
  /** The one of the .deb. */
  system: string | null
  /** The file in other colours, or null for the icon that Atrium comes with. */
  own: string | null
  /** Where the entry of an AppImage finds the icon that Atrium comes with. */
  original: string
}): string | null {
  const { current, system, own, original } = facts
  if (current?.includes(MARK)) return withValues(current, { Icon: own ?? original })
  // Somebody made this one.
  if (current !== null && !current.includes(ICON_MARK)) return current
  if (!own || !system) return null
  const program = /^Exec=(?:"(\/[^"\\]+)"|(\/[^\s"\\]+))/m.exec(system)
  const path = program?.[1] ?? program?.[2]
  return withValues(system, {
    Icon: own,
    // Takes it out of the menu when the .deb is removed.
    ...(path && !/^TryExec=/m.test(system) ? { TryExec: path } : {}),
    'X-Atrium-Entry': 'Icon',
  })
}
