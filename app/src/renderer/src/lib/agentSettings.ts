import { EVENT_STYLES, LENGTHS } from './calendarLook'
import { ALERTS } from './eventAlerts'
import type { DesktopSettings } from '@shared/ipc'
import { languages } from '@shared/languages'
import { INBOX_WIDTH } from './appearance'
import { chatPictures } from './chatPictures'
import { ICON_STYLES, isIconColor } from './appIcon'
import { EMOJI_CHOICES } from './emojiStyle'
import { HOTKEYS } from './hotkeys'
import { newTxnId } from './id'
import { cleanColors, OWN_COLORS } from './ownColors'
import { ACCENTS, accentHex } from './palette'
import { MAX_PHONE_TABS, PHONE_TABS } from './phoneTabs'
import { RAIL_PAGES } from './railPages'
import {
  STORY_VIEWS,
  UNDO_SECONDS,
  clockMinutes,
  snippetName,
  type Prefs,
  type Snippet,
} from './prefs'
import {
  CHAT_ACTIONS,
  CHAT_GESTURES,
  HOVER_EMOJI,
  MAX_REACTIONS,
  MAX_ROW_ACTIONS,
  MESSAGE_ACTIONS,
  MESSAGE_GESTURES,
  isOneEmoji,
} from './quick'
import { ownSounds } from './ownSounds'
import { SOUNDS } from './sound'

/**
 * The settings an AI agent can read and change. What is missing here is on purpose: the proxy and
 * who gives the AI help decide where messages go, and keys never leave this computer.
 */

interface Setting<T> {
  about: string
  /** What the value can be, for the agent. */
  values: string
  /** Gives the value to store, or throws a text that says what is wrong. */
  parse: (value: unknown, now: T) => T
  /** How the agent sees it, when that differs from how it is stored. */
  show?: (value: T) => unknown
}

const oneOf = <T extends string | number>(
  about: string,
  ...allowed: readonly T[]
): Setting<string | number> => ({
  about,
  values: `one of: ${allowed.join(', ')}`,
  parse(value) {
    const found = allowed.find((a) => a === value || String(a) === value)
    if (found === undefined) throw new Error(`must be one of: ${allowed.join(', ')}`)
    return found
  },
})

/** The pictures have to be loaded (loadChatPictures). */
const backgrounds = (): string[] => ['none', 'dots', 'lines', ...chatPictures().map((p) => p.id)]

/** Those of the user have to be loaded too (loadOwnSounds). */
const sounds = (): string[] => [...SOUNDS, ...ownSounds()].map((s) => s.id)

const onOff = (about: string): Setting<boolean> => ({
  about,
  values: 'true or false',
  parse(value) {
    if (typeof value !== 'boolean') throw new Error('must be true or false')
    return value
  },
})

const words = (about: string, max: number): Setting<string> => ({
  about,
  values: `a text of 1 to ${max} characters`,
  parse(value) {
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text || text.length > max || /[\r\n]/.test(text))
      throw new Error(`must be one line of 1 to ${max} characters`)
    return text
  },
})

const accents = ACCENTS.map((a) => a.id).join(', ')

const COMBO =
  /^(g (shift\+)?|((mod|ctrl|alt|shift)\+)*)([^\s+A-Z]|plus|space|arrow(left|right|up|down)|f\d{1,2}|home|end|page(up|down)|insert|enter|delete)$/

const hotkeys: Setting<Prefs['hotkeys']> = {
  about: `Keyboard shortcuts that differ from the normal ones. Give only what changes. Shortcuts: ${HOTKEYS.map((h) => `${h.id} (${h.label}, normally ${h.keys || 'none'})`).join('; ')}.`,
  values:
    'an object such as {"archive": "mod+e"}. mod is Ctrl, or Cmd on a Mac. "" turns a shortcut off, null makes it normal again. "g a" is first G and then A',
  parse(value, now) {
    const next = { ...now }
    for (const [id, keys] of Object.entries(asObject(value))) {
      if (!HOTKEYS.some((h) => h.id === id)) throw new Error(`has no shortcut named ${id}`)
      if (keys === null) delete next[id]
      else if (keys === '' || (typeof keys === 'string' && COMBO.test(keys))) next[id] = keys
      else throw new Error(`: ${JSON.stringify(keys)} is not a shortcut like mod+shift+k`)
    }
    const used = new Map<string, string>()
    for (const h of HOTKEYS) {
      const keys = next[h.id] ?? h.keys
      if (keys && used.has(keys))
        throw new Error(`: ${keys} would be both ${used.get(keys)} and ${h.id}. Change one of them`)
      used.set(keys, h.id)
    }
    return next
  },
}

const snippets: Setting<Snippet[]> = {
  about:
    'Texts to insert by typing / and the name in the message box. This replaces the whole list.',
  values: 'a list such as [{"name": "thanks", "text": "Thank you!"}]',
  parse(value, now) {
    if (!Array.isArray(value) || value.length > 200) throw new Error('must be a list')
    const names = new Set<string>()
    return value.map((item) => {
      const { name, text } = asObject(item)
      const clean = typeof name === 'string' ? snippetName(name).slice(0, 30) : ''
      if (!clean || typeof text !== 'string' || !text.trim())
        throw new Error('needs a name and a text for every snippet')
      if (names.has(clean)) throw new Error(`has two snippets named ${clean}`)
      names.add(clean)
      return {
        id: now.find((s) => s.name === clean)?.id ?? newTxnId(),
        name: clean,
        text: text.trim(),
      }
    })
  },
  show: (list) => list.map(({ name, text }) => ({ name, text })),
}

const someOf = (about: string, max: number, allowed: readonly string[]): Setting<string[]> => ({
  about,
  values: `a list of at most ${max} of: ${allowed.join(', ')}`,
  parse(value) {
    if (
      !Array.isArray(value) ||
      value.length > max ||
      new Set(value).size !== value.length ||
      !value.every((v) => allowed.includes(v as string))
    )
      throw new Error(`must be a list of at most ${max} of: ${allowed.join(', ')}`)
    return value as string[]
  },
})

const reactions: Setting<string[]> = {
  about: 'The emoji to react with in one click. The first is the favourite.',
  values: `a list of 1 to ${MAX_REACTIONS} emoji`,
  parse(value) {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > MAX_REACTIONS ||
      new Set(value).size !== value.length ||
      !value.every((v) => typeof v === 'string' && isOneEmoji(v))
    )
      throw new Error(`must be a list of 1 to ${MAX_REACTIONS} different emoji`)
    return value as string[]
  },
}

const quiet: Setting<number> = {
  about: 'Do not disturb: no notifications until this time.',
  values: '"off", "forever", or a time such as "2026-05-31T09:00:00+02:00"',
  parse(value) {
    if (value === 'off' || value === false) return 0
    if (value === 'forever' || value === true) return -1
    const at = typeof value === 'string' ? Date.parse(value) : NaN
    if (!(at > Date.now())) throw new Error('must be off, forever or a time in the future')
    return at
  },
  show: (at) => (at === -1 ? 'forever' : at > Date.now() ? new Date(at).toISOString() : 'off'),
}

const clock = (about: string): Setting<string> => ({
  about,
  values: 'a time such as "22:00"',
  parse(value) {
    if (typeof value !== 'string' || clockMinutes(value) < 0)
      throw new Error('must be a time such as "22:00"')
    return value
  },
})

const width: Setting<number> = {
  about: 'Width of the inbox in pixels.',
  values: `a number from ${INBOX_WIDTH.min} to ${INBOX_WIDTH.max}`,
  parse(value) {
    if (typeof value !== 'number' || !(value >= INBOX_WIDTH.min && value <= INBOX_WIDTH.max))
      throw new Error(`must be a number from ${INBOX_WIDTH.min} to ${INBOX_WIDTH.max}`)
    return Math.round(value)
  },
}

const accent: Setting<string> = {
  about: 'The accent colour.',
  values: `one of: ${accents}, or a colour such as #0D9488`,
  parse(value) {
    if (typeof value !== 'string' || !accentHex(value))
      throw new Error(`must be one of: ${accents}, or a colour such as #0D9488`)
    return value
  },
}

const iconValues = `one of: original, accent (the same as the accent colour), ${accents}, or a colour such as #0D9488`
const iconColor: Setting<string> = {
  about: 'The colour of the icon of Atrium itself, such as in the taskbar or the Dock.',
  values: iconValues,
  parse(value) {
    if (typeof value !== 'string' || !isIconColor(value)) throw new Error(`must be ${iconValues}`)
    return value
  },
}

const colors = (theme: string): Setting<Prefs['lightColors']> => ({
  about: `Colours of the user on top of the ${theme} theme: bg (background), sidebar, bubble (messages of others) and text. Give only what changes. Text stays readable by itself.`,
  values: 'an object such as {"bg": "#10203a"}. null takes a colour away',
  parse(value, now) {
    const next: Record<string, unknown> = { ...now }
    for (const [name, color] of Object.entries(asObject(value))) {
      if (!(OWN_COLORS as readonly string[]).includes(name))
        throw new Error(`has no colour named ${name}`)
      if (color === null) delete next[name]
      else if (name in cleanColors({ [name]: color })) next[name] = color
      else throw new Error(`: ${name} must be a colour such as #10203a`)
    }
    return cleanColors(next)
  },
})

/** What decides where messages go, and whether they go there without a click. */
const ONLY_USER = [
  'aiUrl',
  'aiProvider',
  'aiLocalUrl',
  'aiLocalModel',
  'claudeModel',
  'claudeFolder',
  'completeMessages',
] as const
type OnlyUser = (typeof ONLY_USER)[number]

type AppName = Exclude<
  keyof Prefs,
  | 'chats'
  | OnlyUser
  | 'panelOpen'
  | 'hiddenAccounts'
  | 'railHidden'
  | 'calendarColors'
  | 'calendarMerged'
>
type DesktopName = Exclude<keyof DesktopSettings, 'proxy' | 'proxyLocked'>

/* eslint-disable @typescript-eslint/no-explicit-any -- every parse gives the type of its setting */
const APP: Record<AppName, Setting<any>> = {
  theme: oneOf('Light or dark.', 'system', 'light', 'dark'),
  lightVariant: oneOf('The light theme.', 'default', 'warm', 'infaris', 'zinc'),
  darkVariant: oneOf('The dark theme.', 'default', 'dim', 'black', 'infaris', 'zinc'),
  accent,
  iconColor,
  iconStyle: oneOf(
    'The icon of Atrium itself: on its colour, or in its colour on a light or dark square.',
    ...ICON_STYLES,
  ),
  lightColors: colors('light'),
  darkColors: colors('dark'),
  textSize: oneOf('Size of the text.', 'small', 'normal', 'large', 'huge'),
  font: oneOf(
    'The font. "readable" needs a font for dyslexia on this computer.',
    'inter',
    'system',
    'readable',
  ),
  emojiStyle: oneOf(
    'Whose emoji to show. All but "system" need the font of that maker on this computer.',
    ...EMOJI_CHOICES,
  ),
  compact: onOff('Less space between rows and messages.'),
  messageStyle: oneOf('How messages look.', 'bubbles', 'flat'),
  bubbleWidth: oneOf('Width of the messages.', 'narrow', 'normal', 'wide'),
  corners: oneOf('Corners.', 'soft', 'square'),
  chatBackground: {
    about:
      'The background of a chat: a pattern, or a picture of the user by its id. add_chat_background adds a picture.',
    get values() {
      return `one of: ${backgrounds().join(', ')}`
    },
    // One that is on another computer only can stay, but not be chosen here.
    parse: (value, now) =>
      value === now ? now : oneOf('', ...backgrounds()).parse(value, now as string),
  },
  showAvatars: onOff('Show pictures of people.'),
  logoSize: oneOf('Size of the network logos.', 'small', 'normal', 'large'),
  logoTone: oneOf('Network logos in quiet or their own colours.', 'quiet', 'color'),
  accountPhotos: onOff(
    'With several accounts on a network, show the profile photo of each in the side bar instead of a letter.',
  ),
  personPhotos: {
    about:
      'The network whose profile photo to show for people who are merged from several networks. A photo chosen for one person goes above it.',
    values: '"auto", or the id of a network such as "whatsapp"',
    parse(value) {
      if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(value))
        throw new Error('must be auto or the id of a network')
      return value
    },
  },
  channelsInInbox: onOff(
    'Show channels, such as those of WhatsApp, among the other chats, with notifications, instead of only in their own list.',
  ),
  mailInInbox: onOff(
    'Show mail among the chats in All chats and Unread, by date, instead of only on the mail screen.',
  ),
  mailImages: onOff(
    'Load pictures from the internet when a mail opens, except in junk. They tell the sender that it was opened.',
  ),
  mailLogos: onOff(
    'Show the logo of the organisation of a sender in mail. Atrium gets it from the website of their mail domain.',
  ),
  calendarStyle: oneOf('How events look in the calendar.', ...EVENT_STYLES),
  calendarHour: oneOf('Height of an hour in the calendar.', 'compact', 'normal', 'roomy'),
  calendarWeekStart: oneOf(
    'The day a week starts on in the calendar.',
    'monday',
    'sunday',
    'saturday',
  ),
  calendarWeekends: onOff('Show weekends in the calendar.'),
  calendarWeekNumbers: onOff('Show week numbers in the calendar.'),
  calendarFrom: clock('When the working day starts in the calendar.'),
  calendarTo: clock('When the working day ends in the calendar.'),
  calendarLength: oneOf('Minutes that a new event takes.', ...LENGTHS),
  calendarDimPast: onOff('Fade events that are over.'),
  calendarAlert: oneOf(
    'Minutes before an event that Atrium tells about it. -1 is never.',
    ...ALERTS,
  ),
  phoneTabs: someOf(
    'Pages in the bar at the bottom of a phone, in their order; the others are under More. Empty: Atrium chooses.',
    MAX_PHONE_TABS,
    PHONE_TABS,
  ),
  railPages: someOf(
    'Pages in the side bar, in their order; the others are under More. Empty: Atrium chooses.',
    RAIL_PAGES.length,
    RAIL_PAGES,
  ),
  railNewChat: onOff('Show the button for a new chat at the top of the side bar.'),
  clock: oneOf('Clock with 12 or 24 hours.', 'system', '12', '24'),
  inboxWidth: width,
  panelSide: oneOf('Side of the details panel.', 'right', 'left'),
  notifications: onOff('Show notifications.'),
  notificationPreview: onOff('Show the text of a message in its notification.'),
  notifyReactions: onOff('Notify when somebody reacts to a message of the user.'),
  copyCodes: onOff('Copy the sign-in code in a new message to the clipboard by itself.'),
  sound: {
    about: 'The sound of a new message: one of Atrium, or a sound file of the user by its id.',
    get values() {
      return `one of: ${sounds().join(', ')}`
    },
    // One that is on another computer only can stay, but not be chosen here.
    parse: (value, now) =>
      value === now ? now : oneOf('', ...sounds()).parse(value, now as string),
  },
  quietUntil: quiet,
  quietHours: onOff('Do not disturb every day between quietFrom and quietTo.'),
  quietFrom: clock('When the daily quiet hours start.'),
  quietTo: clock('When the daily quiet hours end; before quietFrom means the next morning.'),
  privacyScreen: onOff('Blur chats and mail while Atrium is not the window in front.'),
  hideReceipts: onOff('Other people do not see that the user read a message.'),
  hideTyping: onOff('Other people do not see that the user is typing.'),
  readOnAnswer: onOff(
    'An answer or reaction in a chat that is read privately shows that the user read it.',
  ),
  storyViews: oneOf(
    'Whether people see that the user looked at their story. "chats" goes along with hideReceipts.',
    ...STORY_VIEWS,
  ),
  hideDeleted: onOff('Hide messages that were deleted.'),
  mirror: onOff('Pin, mute and mark as unread in the app of the network too.'),
  undoSend: oneOf('Seconds to take a message back before it is sent.', ...UNDO_SECONDS),
  snippets,
  hotkeys,
  quickReactions: reactions,
  hoverEmoji: oneOf('How many of those emoji show on a message you point at.', ...HOVER_EMOJI),
  hoverButtons: someOf(
    'Buttons on a message you point at.',
    MESSAGE_ACTIONS.length,
    MESSAGE_ACTIONS,
  ),
  doubleClick: oneOf('What a double click beside a message does.', ...MESSAGE_GESTURES),
  doubleClickText: oneOf('What a double click on a message does.', ...MESSAGE_GESTURES),
  middleClick: oneOf('What the middle mouse button does on a message.', ...MESSAGE_GESTURES),
  reactionClick: oneOf('A click on a reaction: show who gave it, or give it too.', 'who', 'toggle'),
  swipeReply: onOff('Answer a message with two fingers sideways on the trackpad.'),
  rowActions: someOf('Buttons on a chat you point at.', MAX_ROW_ACTIONS, CHAT_ACTIONS),
  rowMiddleClick: oneOf('What the middle mouse button does on a chat.', ...CHAT_GESTURES),
  rowDoubleClick: oneOf('What a double click on a chat does.', ...CHAT_GESTURES),
  rowSwipeLeft: oneOf('What swiping a chat to the left does.', ...CHAT_GESTURES),
  rowSwipeRight: oneOf('What swiping a chat to the right does.', ...CHAT_GESTURES),
  haptics: onOff('Let a phone tick when the user swipes, holds or taps a button.'),
  enterSends: oneOf('Send with Enter, or with Ctrl or Cmd and Enter.', 'enter', 'mod'),
  formatBar: onOff('Show buttons for bold and the like on selected text.'),
  spellcheck: onOff('Check spelling in the message box.'),
  smileys: onOff('Turn :) into an emoji while typing.'),
  cleanLinks: onOff('Take the tracking parts out of a link that is pasted in the message box.'),
  bigEmoji: onOff('Show a message of only emoji large.'),
  linkPreviews: onOff(
    'Show a preview of links in messages. For a link that is sent, its page is opened to make one.',
  ),
  viewerDetails: onOff('Show the technical details beside a photo, video or file that is open.'),
  viewerDetailsMore: onOff('Show all technical details there, not only the usual ones.'),
  playNextVoice: onOff('After a voice message, play the one right after it too.'),
  readOnArchive: onOff('Mark a chat as read when it is archived.'),
  aiModel: words('The model for summaries and translations.', 100),
  transcribeModel: words('The model that turns voice messages into text.', 100),
  voiceText: onOff('Turn new voice messages into text, with the speech model on this computer.'),
  language: words('The language of summaries and translations, such as English.', 40),
  uiLanguage: oneOf('The language of Atrium. A change reloads the window.', ...languages, 'system'),
}

const DESKTOP: Record<DesktopName, Setting<any>> = {
  tray: onOff('Keep running in the system tray when the window closes.'),
  openAtLogin: onOff('Start Atrium with the computer.'),
  globalHotkey: {
    about: 'A shortcut that shows Atrium from any app.',
    values: 'an Electron accelerator such as "Control+Shift+A", or "" for none',
    parse(value) {
      if (typeof value !== 'string' || value.length > 60) throw new Error('must be a text')
      return value
    },
  },
  autoUpdate: onOff('Update by itself.'),
  betaUpdates: onOff('Also get beta versions.'),
  hideFromCapture: onOff('Keep Atrium out of screenshots, recordings and shared screens.'),
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('must be an object')
  return value as Record<string, unknown>
}

/** Every setting with its value now. `desktop` is null outside the desktop app. */
export function describeSettings(prefs: Prefs, desktop: DesktopSettings | null) {
  const out: Record<string, { value: unknown; about: string; values: string }> = {}
  const add = <T extends object>(table: Record<string, Setting<unknown>>, now: T): void => {
    for (const [name, s] of Object.entries(table)) {
      const value = now[name as keyof T]
      out[name] = { value: s.show ? s.show(value) : value, about: s.about, values: s.values }
    }
  }
  add(APP, prefs)
  if (desktop) add(DESKTOP, desktop)
  return out
}

/** Checks everything first, so a mistake changes nothing. */
export function parseSettings(
  input: unknown,
  prefs: Prefs,
  desktop: DesktopSettings | null,
): { app: Partial<Prefs>; desktop: Partial<DesktopSettings> } {
  const out = { app: {} as Record<string, unknown>, desktop: {} as Record<string, unknown> }
  const entries = Object.entries(asObject(input))
  if (entries.length === 0) throw new Error('Say which settings to change')
  for (const [name, value] of entries) {
    const inApp = Object.hasOwn(APP, name)
    if (!inApp && !(desktop && Object.hasOwn(DESKTOP, name)))
      throw new Error(
        name === 'proxy' || ONLY_USER.some((own) => own === name)
          ? `Only the user can change ${name}, in the settings of Atrium`
          : `There is no setting ${name}. See get_settings`,
      )
    try {
      if (inApp) out.app[name] = APP[name as AppName].parse(value, prefs[name as AppName])
      else out.desktop[name] = DESKTOP[name as DesktopName].parse(value, undefined)
    } catch (error) {
      throw new Error(`${name} ${error instanceof Error ? error.message : 'is wrong'}`, {
        cause: error,
      })
    }
  }
  return out
}
