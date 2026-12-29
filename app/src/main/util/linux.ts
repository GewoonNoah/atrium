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
  if (facts.current !== null) return facts.current.includes(MARK) && facts.current !== facts.wanted
  return !facts.installed && !facts.madeBefore
}
