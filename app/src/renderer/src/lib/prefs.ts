import { ORIGINAL_ICON, type IconStyle } from './appIcon'
import type { EmojiChoice } from './emojiStyle'
import type { ThemeMode } from '@shared/ipc'
import type { AiProvider, ClaudeChoice } from './aiProvider'
import { DEFAULT_ACCENT } from './palette'
import type { OwnColors } from './ownColors'
import type { PhoneTab } from './phoneTabs'
import type { RailPage } from './railPages'
import { storedLanguage, type UiLanguage } from './i18n'
import {
  cleanReactions,
  type ChatAction,
  type ChatGesture,
  type MessageAction,
  type MessageGesture,
} from './quick'
import type { SoundId } from './sound'

export interface Snippet {
  id: string
  /** Typed after a slash in the composer. */
  name: string
  text: string
}

/** Choices for one conversation; anything absent follows the general setting. */
export interface ChatPrefs {
  incognito?: boolean
  sound?: SoundId
  /** What AI agents write is folded into one line and does not notify. */
  hideAgents?: boolean
}

/** The part after the slash: lower case, without spaces. */
export const snippetName = (v: string): string =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')

export const UNDO_SECONDS = [0, 5, 10, 20, 30] as const

/** The emoji to react with in one click, never an empty list. */
export function favourites(stored: readonly unknown[]): string[] {
  const own = cleanReactions(stored)
  return own.length > 0 ? own : defaultPrefs.quickReactions
}

const plainEmoji = (emoji: string): string => emoji.replaceAll('\uFE0F', '')

/** Whether a chat takes this reaction. Some networks write an emoji without its last, invisible part. */
export function takesReaction(allowed: readonly string[] | undefined, emoji: string): boolean {
  return !allowed?.length || allowed.some((a) => plainEmoji(a) === plainEmoji(emoji))
}

/** Your usual reactions that this chat takes, or else the first ones that it does take. */
export function favouritesIn(
  stored: readonly unknown[],
  allowed: readonly string[] | undefined,
): string[] {
  const own = favourites(stored)
  if (!allowed?.length) return own
  const fit = own.filter((e) => takesReaction(allowed, e))
  return fit.length > 0 ? fit : allowed.slice(0, own.length)
}

export type TextSize = 'small' | 'normal' | 'large' | 'huge'
export type MessageStyle = 'bubbles' | 'flat'
export type BubbleWidth = 'narrow' | 'normal' | 'wide'
export type CornerStyle = 'soft' | 'square'
/** A pattern, or one of your own pictures (lib/chatPictures.ts). */
export type ChatBackground = 'none' | 'dots' | 'lines' | `photo-${string}`
export type FontChoice = 'inter' | 'system' | 'readable'
export type LogoSize = 'small' | 'normal' | 'large'
export type LogoTone = 'quiet' | 'color'
export type ClockFormat = 'system' | '12' | '24'
export type PanelSide = 'right' | 'left'

export const STORY_VIEWS = ['chats', 'always', 'never'] as const
export type StoryViews = (typeof STORY_VIEWS)[number]

export interface Prefs {
  theme: ThemeMode
  textSize: TextSize
  /** Density: tight rows and messages. */
  compact: boolean
  panelOpen: boolean

  /** Look. Unknown or damaged values fall back in lib/appearance.ts. */
  lightVariant: 'default' | 'warm' | 'infaris' | 'zinc'
  darkVariant: 'default' | 'dim' | 'black' | 'infaris' | 'zinc'
  /** A preset id or "#rrggbb". */
  accent: string
  /** The icon of the app: "original", "accent" for the colour above, a preset id or "#rrggbb". */
  iconColor: string
  iconStyle: IconStyle
  /** Your own background and other colours on top of the light and the dark theme. */
  lightColors: OwnColors
  darkColors: OwnColors
  messageStyle: MessageStyle
  bubbleWidth: BubbleWidth
  corners: CornerStyle
  chatBackground: ChatBackground
  font: FontChoice
  /** Whose emoji to show (lib/emojiStyle.ts). */
  emojiStyle: EmojiChoice
  showAvatars: boolean
  logoSize: LogoSize
  logoTone: LogoTone
  /** Your own photo instead of a letter, where a network has several accounts. */
  accountPhotos: boolean
  /** The network whose photo to show for a merged person, or 'auto' (lib/personPhoto.ts). */
  personPhotos: string
  clock: ClockFormat
  /** Width of the inbox in px. */
  inboxWidth: number
  panelSide: PanelSide

  notifications: boolean
  notificationPreview: boolean
  /** Also when somebody reacts to a message of yours. */
  notifyReactions: boolean
  /** A sign-in code in a new message goes to the clipboard by itself. */
  copyCodes: boolean
  sound: SoundId
  /** Do not disturb until this time; -1 is until turned off. */
  quietUntil: number
  /** Do not disturb every day between two times, "22:00" to "07:00"; the end may be the next day. */
  quietHours: boolean
  quietFrom: string
  quietTo: string

  /** Read without telling the other side. */
  hideReceipts: boolean
  hideTyping: boolean
  /** An answer in a chat that is read privately tells after all that you read it. The core does it. */
  readOnAnswer: boolean
  /** Whether people can see that you looked at their story: as with receipts in chats, or by itself. */
  storyViews: StoryViews
  hideDeleted: boolean
  /** Chats and mail are blurred while Atrium is not the window in front. */
  privacyScreen: boolean
  /** Pin, mute and mark as unread on the network itself too. */
  mirror: boolean
  chats: Record<string, ChatPrefs>
  /** Accounts whose chats stay out of All chats and show only when you open their own inbox. */
  hiddenAccounts: string[]
  /** Channels are among the other chats, and may notify, instead of only in their own list. */
  channelsInInbox: boolean
  /** Mail is among the chats, by date, instead of only on its own screen. */
  mailInInbox: boolean
  /** Pictures from the internet show when a mail opens, except in junk. */
  mailImages: boolean
  /** Senders have the logo of their organisation, which the core gets from its site. */
  mailLogos: boolean

  /** The calendar. Damaged values fall back in lib/calendarLook.ts. */
  calendarStyle: string
  calendarHour: string
  calendarWeekStart: string
  calendarWeekends: boolean
  calendarWeekNumbers: boolean
  /** The working day, "09:00" to "17:00"; the hours outside it are a little darker. */
  calendarFrom: string
  calendarTo: string
  /** Minutes of a new event. */
  calendarLength: number
  calendarDimPast: boolean
  /** Minutes before an event that Atrium tells about it; -1 is never. */
  calendarAlert: number
  /** Your own colour for a calendar, "#rrggbb" by its id. Only in Atrium. */
  calendarColors: Record<string, string>
  /** Which events that are the same show as one, see lib/mergeEvents.ts. */
  calendarMerged: Record<string, string>

  /** The pages in the bar at the bottom of a phone, in their order. Empty: Atrium chooses. */
  phoneTabs: PhoneTab[]
  /** The pages in the side bar, in their order. Empty: Atrium chooses. */
  railPages: RailPage[]
  /** The button for a new chat at the top of the side bar. */
  railNewChat: boolean
  /** Accounts without a button of their own in the side bar; they are under More. */
  railHidden: string[]

  /** Seconds to take back a message before it goes out. */
  undoSend: number
  snippets: Snippet[]
  hotkeys: Record<string, string>

  /** Emoji to react with in one click. The first is your favourite. */
  quickReactions: string[]
  /** How many of them show when you point at a message. */
  hoverEmoji: number
  /** The buttons that show when you point at a message. */
  hoverButtons: MessageAction[]
  /** Double click beside a message, and on its text. */
  doubleClick: MessageGesture
  doubleClickText: MessageGesture
  middleClick: MessageGesture
  /** A click on a reaction shows who gave it, or gives it yourself. */
  reactionClick: 'who' | 'toggle'
  /** Two fingers sideways over a message answers it. */
  swipeReply: boolean
  /** The buttons that show when you point at a chat in the inbox. */
  rowActions: ChatAction[]
  rowMiddleClick: ChatGesture
  rowDoubleClick: ChatGesture
  rowSwipeLeft: ChatGesture
  rowSwipeRight: ChatGesture
  /** A phone ticks when you swipe, hold or tap a button. */
  haptics: boolean

  /** Enter sends, or Ctrl/Cmd and Enter with Enter for a new line. */
  enterSends: 'enter' | 'mod'
  /** Buttons for bold and the like when text in the message field is selected. */
  formatBar: boolean
  spellcheck: boolean
  /** ":)" becomes an emoji while typing. */
  smileys: boolean
  /** A link you paste in the message field loses the parts that only follow who clicks it. */
  cleanLinks: boolean
  bigEmoji: boolean
  linkPreviews: boolean
  /** The technical details show beside a photo, video or file that is open. */
  viewerDetails: boolean
  /** And all of them, with what few people look for. */
  viewerDetailsMore: boolean

  /** The voice message right after the one that ended plays too. */
  playNextVoice: boolean
  readOnArchive: boolean

  /** Who gives the AI help on this computer (lib/aiProvider.ts). */
  aiProvider: AiProvider
  aiUrl: string
  aiModel: string
  /** The program with models on this computer or in its network, and the model in it. */
  aiLocalUrl: string
  aiLocalModel: string
  claudeModel: ClaudeChoice
  /** The folder with the sign-in of Claude Code to use; empty for the one it uses by itself. */
  claudeFolder: string
  /** The rest of a message shows while you write it. It asks without a click, so it starts off. */
  completeMessages: boolean
  transcribeModel: string
  /** Voice messages get their text by themselves, once the speech model is on this computer. */
  voiceText: boolean
  /** Language of AI answers. */
  language: string
  /** Language of the interface; a change reloads the window. */
  uiLanguage: UiLanguage
}

const KEY = 'atrium.prefs'
/**
 * Stored next to the settings, because defaults are saved as if chosen. Before 2 the default accent
 * was indigo; before 3 the network logos were quiet by default; before 4 the language was the one
 * of the computer.
 */
const DEFAULTS_VERSION = 4

export const defaultPrefs: Prefs = {
  theme: 'system',
  textSize: 'normal',
  compact: false,
  panelOpen: true,
  lightVariant: 'default',
  darkVariant: 'default',
  accent: DEFAULT_ACCENT,
  iconColor: ORIGINAL_ICON,
  iconStyle: 'color',
  lightColors: {},
  darkColors: {},
  messageStyle: 'bubbles',
  bubbleWidth: 'normal',
  corners: 'soft',
  chatBackground: 'none',
  font: 'inter',
  emojiStyle: 'system',
  showAvatars: true,
  logoSize: 'normal',
  logoTone: 'color',
  accountPhotos: true,
  personPhotos: 'auto',
  clock: 'system',
  inboxWidth: 340,
  panelSide: 'right',
  notifications: true,
  notificationPreview: true,
  notifyReactions: true,
  copyCodes: false,
  sound: 'soft',
  quietUntil: 0,
  quietHours: false,
  quietFrom: '22:00',
  quietTo: '07:00',
  hideReceipts: false,
  hideTyping: false,
  readOnAnswer: false,
  storyViews: 'chats',
  hideDeleted: false,
  privacyScreen: false,
  mirror: false,
  chats: {},
  hiddenAccounts: [],
  channelsInInbox: false,
  mailInInbox: false,
  mailImages: true,
  mailLogos: true,
  calendarStyle: 'soft',
  calendarHour: 'normal',
  calendarWeekStart: 'monday',
  calendarWeekends: true,
  calendarWeekNumbers: false,
  calendarFrom: '09:00',
  calendarTo: '17:00',
  calendarLength: 60,
  calendarDimPast: true,
  calendarAlert: 10,
  calendarColors: {},
  calendarMerged: {},
  phoneTabs: [],
  railPages: [],
  railNewChat: true,
  railHidden: [],
  undoSend: 0,
  snippets: [],
  hotkeys: {},
  quickReactions: ['👍', '❤️', '😂', '😮', '😢', '🙏'],
  hoverEmoji: 3,
  hoverButtons: ['react', 'reply', 'forward', 't3'],
  doubleClick: 'reply',
  doubleClickText: 'none',
  middleClick: 't3',
  reactionClick: 'who',
  swipeReply: true,
  rowActions: ['read', 'archive'],
  rowMiddleClick: 'none',
  rowDoubleClick: 'none',
  rowSwipeLeft: 'none',
  rowSwipeRight: 'none',
  haptics: true,
  enterSends: 'enter',
  formatBar: true,
  spellcheck: true,
  smileys: false,
  cleanLinks: true,
  bigEmoji: true,
  linkPreviews: true,
  viewerDetails: false,
  viewerDetailsMore: false,
  playNextVoice: true,
  readOnArchive: false,
  aiProvider: 'service',
  aiUrl: 'https://api.openai.com/v1',
  aiModel: 'gpt-4o-mini',
  aiLocalUrl: 'http://localhost:11434/v1',
  aiLocalModel: '',
  claudeModel: 'sonnet',
  claudeFolder: '',
  completeMessages: false,
  transcribeModel: 'whisper-1',
  voiceText: true,
  language: 'English',
  uiLanguage: 'en',
}

export interface Privacy {
  receipts: boolean
  typing: boolean
}

/** What the other side may see in this conversation. */
export function privacyOf(prefs: Prefs, key: string): Privacy {
  const own = prefs.chats[key]?.incognito
  if (own !== undefined) return { receipts: !own, typing: !own }
  return { receipts: !prefs.hideReceipts, typing: !prefs.hideTyping }
}

/** Whether people can see that you looked at their story. The core has the same rule (TellsStories). */
export const storiesShown = (prefs: Prefs): boolean =>
  prefs.storyViews === 'always' || (prefs.storyViews === 'chats' && !prefs.hideReceipts)

/** Every chat is read privately, except those with their own choice. Typing may still show. */
export const privateByDefault = (prefs: Prefs): boolean => prefs.hideReceipts

/** Changes the choices for one chat. Undefined goes back to the general setting. */
export function withChatPref(prefs: Prefs, key: string, patch: ChatPrefs): Prefs['chats'] {
  const { [key]: old, ...rest } = prefs.chats
  const own = Object.fromEntries(
    Object.entries({ ...old, ...patch }).filter(([, value]) => value !== undefined),
  )
  return Object.keys(own).length > 0 ? { ...rest, [key]: own } : rest
}

/**
 * Hides or shows reading and typing in one chat; only a difference with the general setting is kept.
 * When every chat is read privately, the general setting also decides if typing shows.
 */
export function withIncognito(prefs: Prefs, key: string, incognito: boolean): Prefs['chats'] {
  const general = incognito ? prefs.hideReceipts : !prefs.hideReceipts && !prefs.hideTyping
  return withChatPref(prefs, key, { incognito: general ? undefined : incognito })
}

/** Minutes after midnight of a time such as "22:00"; -1 when it is not a time. */
export function clockMinutes(clock: string): number {
  const parts = /^(\d{1,2}):(\d{2})$/.exec(clock)
  const hours = Number(parts?.[1])
  const minutes = Number(parts?.[2])
  return parts && hours < 24 && minutes < 60 ? hours * 60 + minutes : -1
}

/** When the quiet hours that are going on end, or 0 outside them. They may run past midnight. */
export function quietHoursEnd(prefs: Prefs, now: number): number {
  if (!prefs.quietHours) return 0
  const from = clockMinutes(prefs.quietFrom)
  const to = clockMinutes(prefs.quietTo)
  if (from < 0 || to < 0 || from === to) return 0
  const date = new Date(now)
  const at = date.getHours() * 60 + date.getMinutes()
  const inside = from < to ? at >= from && at < to : at >= from || at < to
  if (!inside) return 0
  // The end is today, or tomorrow when the hours started before midnight.
  date.setHours(Math.floor(to / 60), to % 60, 0, 0)
  if (date.getTime() <= now) date.setDate(date.getDate() + 1)
  return date.getTime()
}

export function isQuiet(prefs: Prefs, now: number): boolean {
  return prefs.quietUntil === -1 || prefs.quietUntil > now || quietHoursEnd(prefs, now) > 0
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? { ...fallback, ...(JSON.parse(raw) as Partial<T>) } : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage may be unavailable; the value then lasts for this session only.
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Keeps a stored value only when it has the same kind as the default (damaged storage). */
function sameKind(fallback: unknown, value: unknown): boolean {
  if (Array.isArray(fallback)) return Array.isArray(value)
  if (isObject(fallback)) return isObject(value)
  return typeof fallback === typeof value
}

/**
 * For a while a second account on a network had a conversation of its own, "c:person@account". It
 * is part of the conversation of the person now: its choices and draft move there.
 */
function joinAccounts<T>(
  record: Record<string, T>,
  join: (own: T, other: T) => T,
): Record<string, T> {
  const out: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    const to = key.startsWith('c:') ? (key.split('@')[0] as string) : key
    out[to] = to in out ? join(out[to] as T, value) : value
  }
  return out
}

/** Reading privately on one of the accounts stays private: it must not turn off by itself. */
const joinChatPrefs = (a: ChatPrefs, b: ChatPrefs): ChatPrefs => ({
  ...b,
  ...a,
  ...((a.incognito || b.incognito) && { incognito: true }),
})

const joinDrafts = (a: Draft, b: Draft): Draft => ({
  text: `${a.text}\n${b.text}`,
  at: Math.max(a.at, b.at),
})

export function loadPrefs(): Prefs {
  const stored = read<Record<string, unknown>>(KEY, {})
  const prefs: Record<string, unknown> = { ...defaultPrefs }
  for (const [name, fallback] of Object.entries(defaultPrefs)) {
    if (sameKind(fallback, stored[name])) prefs[name] = stored[name]
  }
  const version = typeof stored.defaultsVersion === 'number' ? stored.defaultsVersion : 1
  if (version < 2 && prefs.accent === 'indigo') prefs.accent = DEFAULT_ACCENT
  if (version < 3) prefs.logoTone = defaultPrefs.logoTone
  prefs.uiLanguage = storedLanguage(prefs.uiLanguage, version)
  const loaded = prefs as unknown as Prefs
  return { ...loaded, chats: joinAccounts(loaded.chats, joinChatPrefs) }
}
export const savePrefs = (prefs: Prefs): void =>
  write(KEY, { ...prefs, defaultsVersion: DEFAULTS_VERSION })

/** Calls back when another window of the app changed the settings. */
export function watchPrefs(onChange: (prefs: Prefs) => void): void {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) onChange(loadPrefs())
  })
}

const DRAFTS = 'atrium.drafts'

export interface Draft {
  text: string
  at: number
}

export function loadDrafts(): Record<string, Draft> {
  const stored = read<Record<string, unknown>>(DRAFTS, {})
  const drafts: Record<string, Draft> = {}
  for (const [key, value] of Object.entries(stored)) {
    if (isObject(value) && typeof value.text === 'string' && typeof value.at === 'number') {
      drafts[key] = { text: value.text, at: value.at }
    }
  }
  return joinAccounts(drafts, joinDrafts)
}

let draftTimer: ReturnType<typeof setTimeout> | undefined
let unsaved: Record<string, Draft> | undefined

export function saveDrafts(drafts: Record<string, Draft>): void {
  clearTimeout(draftTimer)
  unsaved = drafts
  draftTimer = setTimeout(flushDrafts, 300)
}

/** What still waits to be written, for a window that closes. */
export function flushDrafts(): void {
  clearTimeout(draftTimer)
  if (unsaved) write(DRAFTS, unsaved)
  unsaved = undefined
}
