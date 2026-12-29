import type { EventSource } from '@/lib/eventSource'
import type { Chip } from '@/lib/searchScope'
import type { ThemeMode } from '@shared/ipc'
import type { AtriumClient } from '@/api/client'
import type {
  Account,
  AgentRequest,
  Attachment,
  Chat,
  ChatPatch,
  ChatRule,
  Contact,
  ContactCard,
  FileOptions,
  GeoLocation,
  Health,
  HistoryImport,
  Label,
  LoginStep,
  Mention,
  Message,
  NetworkID,
  NewChatRule,
  Outgoing,
  Reminder,
  StreamEvent,
} from '@/api/types'
import type { MailRule, MailTemplate, NewMailRule } from '@/api/mail'
import type { CalendarAccount, CalendarDraft, CalendarItem } from '@/api/calendar'
import type { CalendarOffer } from '@/lib/calendarOffer'
import type { InboxTab } from '@/lib/merge'
import type { ChatPrefs, Draft, Prefs } from '@/lib/prefs'
import type { ShownDeleted } from '@/lib/shownDeleted'
import type { MailShare } from '@/lib/share'
import type { MailActions, MailState } from './mail'
import type { DataState } from './reducers'

export type CoreUiStatus = 'connecting' | 'ready' | 'restarting' | 'failed'
export type View =
  | 'inbox'
  | 'mail'
  | 'today'
  | 'calendar'
  | 'files'
  | 'calls'
  | 'communities'
  | 'ask'
  | 'status'
  | 'stats'
  | 'add-account'
  | 'move-accounts'
  | 'settings'
export type SettingsSection =
  | 'accounts'
  | 'sync'
  | 'cloud'
  | 'appearance'
  | 'privacy'
  | 'notifications'
  | 'writing'
  | 'rules'
  | 'shortcuts'
  | 'handsfree'
  | 'extras'
  | 'system'
  | 'about'

export interface TimelineMeta {
  status: 'loading' | 'ready' | 'error'
  hasMore: boolean
  loadingMore: boolean
  /** Everything stored from this time on is loaded; undefined when nothing is. */
  from?: number
  /** The chats this was loaded for. With other chats in the conversation it starts again. */
  chats?: string
}

export interface LoginState {
  step: LoginStep | null
  network: NetworkID | null
  /** Set when this does something more for an account that is here already. */
  extra?: { accountId: string; flowId: string }
  busy: boolean
  /** The window with the site of the network is open. */
  onSite?: boolean
  /** The sign-in page closed while this one could still finish: it goes on without the page. */
  away?: boolean
  error: string | null
}

export interface Toast {
  id: number
  text: string
  /** 'done' only for something that worked, not for a hint or for why nothing happened. */
  tone: 'info' | 'done' | 'error'
  undo?: () => void
  action?: { label: string; run: () => void }
}

/** A photo or video, and the message it came with. */
export interface MediaItem {
  attachment: Attachment
  message: Message
}

/** Photos and videos of a chat to leaf through. */
export interface MediaLightbox {
  items: MediaItem[]
  index: number
}

/** The full-window viewer: media of a chat, or the profile photo of a person or group. */
export type Lightbox = MediaLightbox | { photo: { name: string; url: string } }

/** The one dialog that can be open on top of the app. */
export type DialogState =
  | { type: 'snooze'; key: string }
  /** Go to a day in the chat that is open. */
  | { type: 'go-date' }
  | { type: 'merge'; key: string }
  | { type: 'new-chat' }
  | { type: 'new-coder' }
  | { type: 'coder'; chatId: string }
  | { type: 'broadcast' }
  | { type: 'poll'; chatId: string; out: Partial<Outgoing> }
  | { type: 'location'; chatId: string }
  | { type: 'send-contacts'; chatId: string }
  | { type: 'schedule'; chatId: string; text: string; mentions: Mention[]; onDone: () => void }
  | { type: 'reschedule'; id: string }
  | { type: 'forward'; message: Message; more?: Message[] }
  | { type: 'share-contact'; contact: ContactCard }
  | { type: 't3'; key: string; message?: Message }
  | { type: 'agents'; key: string }
  /** Without a key: in all chats. */
  | { type: 'style'; key?: string }
  | { type: 'remind'; message: Message; at?: number }
  | { type: 'edits'; message: Message }
  | { type: 'deleted'; message: Message }
  | { type: 'message-info'; message: Message }
  | { type: 'poll-votes'; message: Message }
  | { type: 'labels'; key: string }
  | { type: 'label'; label?: Label; chat?: { key: string; labels: string[] } }
  | { type: 'rename'; key: string }
  | { type: 'edit-chat'; key: string }
  | { type: 'topic'; chatId: string }
  | { type: 'join-requests'; chatId: string }
  | { type: 'add-member'; chatId: string }
  | { type: 'bookmarks' }
  | { type: 'reminders' }
  | { type: 'shortcuts' }
  | { type: 'spaces'; accountId: string }
  | { type: 'work-status'; accountId: string }
  | { type: 'summary'; key: string }
  /** With `ask` it is an AI agent that wants this mailbox. `instead` is a web mailbox to replace. */
  | { type: 'mail-add'; ask?: AgentRequest; instead?: string; email?: string }
  | { type: 'mail-edit'; id: string }
  /** A group of mailboxes: the one to change, or a new one that starts with a mailbox. */
  | { type: 'mail-group'; group?: string; mailbox?: string }
  | { type: 'mail-signin'; id: string }
  | {
      type: 'mail-when'
      title: string
      sub?: string
      action: string
      at?: number
      run: (at: number) => Promise<void> | void
    }
  | { type: 'chat-rule'; rule: ChatRule | NewChatRule }
  | { type: 'mail-rule'; rule: MailRule | NewMailRule }
  | { type: 'mail-template'; start: Partial<MailTemplate> }
  /** With `ids` this mail goes into the folder once it is made. */
  | { type: 'mail-folder'; mailbox: string; parent?: string; ids?: readonly string[] }
  | { type: 'mail-share'; share: MailShare }
  | { type: 'calendar-event'; event: CalendarItem }
  /** The times in which there is nothing yet. */
  | { type: 'calendar-free' }
  /** Without an event a new one; `start` is what is filled in already. */
  | {
      type: 'calendar-edit'
      event?: CalendarItem
      start?: Partial<CalendarDraft>
      source?: EventSource
      /** It is about every time of the event. */
      series?: boolean
    }
  /** With an account a new sign-in for it. `offer` is what fits an account that was just connected. */
  | {
      type: 'calendar-add'
      account?: CalendarAccount
      ask?: AgentRequest
      offer?: CalendarOffer
    }
  /** The mailboxes that somebody has in Calendar by Infaris, to add them here. */
  | { type: 'calendar-mail'; accountId: string }
  /** The logo of the account that this calendar comes from. */
  | { type: 'calendar-logo'; calendarId: string; name: string }
  /** Atrium in the browser on an iPhone, see web/shared.ts. */
  | { type: 'mail-paste' }
  | {
      type: 'mail-document'
      url: string
      load: () => Promise<Blob>
      name: string
      size?: number
      save: () => void
    }
  | { type: 'mail-picture'; url: string; name: string; save: () => void }
  | {
      type: 'confirm'
      title: string
      text: string
      action: string
      danger?: boolean
      /** An extra choice; `run` hears whether it was ticked. */
      also?: string
      /** One of these has to be picked, the first unless the person takes another; `run` hears which. */
      choices?: ConfirmChoice[]
      run: (also?: boolean, choice?: string) => Promise<void> | void
    }

export interface ConfirmChoice {
  id: string
  label: string
  text: string
  /** An extra choice that only comes with this one. */
  also?: string
}

/** What the side panel shows instead of the details of the chat. */
export type SidePanel = { type: 'thread'; root: Message } | { type: 'find' } | { type: 'files' }

/** What the chat list needs to be there before anything is loaded. */
export interface ListCopy {
  accounts: Account[]
  chats: Chat[]
  contacts: Contact[]
  labels: Label[]
}

export interface UiState {
  coreStatus: CoreUiStatus
  coreMessage: string
  streamOpen: boolean
  loaded: boolean
  /** The chats on the screen that a browser kept from last time, until the real ones are here. */
  copied: ReadonlySet<string> | null
  loadError: string | null
  /** The settings of the core are in. Until then nobody is told that the user reads or types. */
  settled: boolean
  /** Bumped whenever the client is replaced; media URLs depend on it. */
  epoch: number
  health: Health | null
  /** Made-up chats are on the screen, for a person who looks around first. */
  sample: boolean
  view: View
  /** The network to sign in to when the add-account page opens. */
  signInTo: NetworkID | null
  /** That account is on this computer, and not where most chats come from. */
  signInAside: boolean
  settingsSection: SettingsSection
  /** On a phone: whether a page of the settings is open, or the list of pages. */
  settingsPage: boolean
  /** The setting to scroll to once its page is shown: the id of a SettingEntry. */
  settingsTarget: string | null
  tab: InboxTab
  networkFilter: NetworkID | null
  /** One account of the filtered network, when the user has several there. */
  accountFilter: string | null
  labelFilter: string | null
  /** The community whose groups the list shows. */
  communityFilter: string | null
  /** Where somebody was when they opened it. */
  communityFrom: View
  activeKey: string | null
  /** Unread count when the active conversation was opened; places the "New" divider. */
  openedUnread: number
  /** The conversation whose new messages stay unread until somebody gets to them, after a jump. */
  unreadHeld: string | null
  /** Counts the moves to old messages and back: the timeline starts again after each. */
  jumps: number
  /** Message to scroll to and flash once it is in the timeline. */
  highlightId: string | null
  cursorKey: string | null
  /** Chats picked in the inbox to change together. */
  selected: readonly string[]
  /**
   * Files dropped on a chat in the inbox, until its message field takes them. `chatId` is the one
   * to write in when a conversation has several.
   */
  dropped: { key: string; files: File[]; chatId?: string } | null
  panelOpen: boolean
  /** The open chat has the room of the inbox too, until the inbox is shown again. */
  inboxHidden: boolean
  paletteOpen: boolean
  /** The filters that the command bar opens with, such as only the calendar. */
  paletteChips: Chip[]
  /** Closes the menu that lies over the bottom of a phone; null when there is none. */
  sheet: (() => void) | null
  dialog: DialogState | null
  side: SidePanel | null
  /** Conversations that were open before and after this one. */
  back: string[]
  ahead: string[]
  /** Set in a window that shows a single conversation. */
  soloKey: string | null
  drafts: Record<string, Draft>
  /** Until when the status updates of each person were looked at. */
  statusSeen: Record<string, number>
  /** New stories are being fetched. */
  statusBusy: boolean
  /** The network whose updates the Status page shows, or null for all. */
  statusNetwork: NetworkID | null
  /** The import of all older messages, per network; null until someone looks at it. */
  history: HistoryImport[] | null
  /** Goes up when the rules or the words that notify changed. */
  rulesVersion: number
  /**
   * Goes up for a chat when somebody began to write there and sent nothing, and for '' when the
   * settings for that changed.
   */
  typedVersions: Record<string, number>
  /** What the page for questions looks in; null is everything. */
  askIn: { title: string; chatIds: string[] } | null
  /** Messages that can still be taken back, with the time they go out. */
  held: Record<string, number>
  lightbox: Lightbox | null
  toast: Toast | null
  replyTo: Message | null
  /** Ids of the messages that are ticked; null when nothing is being selected. */
  selection: string[] | null
  /** Deleted messages of the open chat that show what they said. */
  shownDeleted: ShownDeleted
  /** The message that is being edited. `draft` is the new text when saving it did not work. */
  editing: (Message & { draft?: string }) | null
  timelines: Record<string, TimelineMeta>
  /** Chats of which the network has nothing older than what is here. */
  historyEnd: Record<string, true>
  login: LoginState
  /** What AI agents asked and is not finished yet, oldest first. */
  agentRequests: AgentRequest[]
  /** The request whose sign-in page is open. */
  agentLogin: AgentRequest | null
  mail: MailState
  prefs: Prefs
}

export interface Actions {
  /** Starts with the core of the desktop app, or with a client that is there already. */
  connect(client?: AtriumClient): Promise<void>
  retryCore(): Promise<void>
  loadAll(): Promise<void>
  /** Fills the screen with what a browser kept, before there is a connection. */
  showCopy(copy: ListCopy): void
  handleEvent(event: StreamEvent): void

  setView(view: View): void
  /** Opens the sign-in page of one network. */
  signIn(network: NetworkID, aside?: boolean): void
  /**
   * With a section it opens that page, also where the list of pages comes first. With a target it
   * goes to that setting on the page.
   */
  openSettings(section?: SettingsSection, target?: string): void
  setTab(tab: InboxTab): void
  /** Shows one network only, or with an account only that account of it. */
  setNetworkFilter(network: NetworkID | null, account?: string | null): void
  setLabelFilter(label: string | null): void
  /** Shows the groups of one community. */
  openCommunity(id: string): void
  /** Back to where it was opened. Returns false when none is open. */
  leaveCommunity(): boolean
  loadArchived(): Promise<void>
  setPanelOpen(open: boolean): void
  setPaletteOpen(open: boolean, chips?: Chip[]): void
  openDialog(dialog: DialogState): void
  closeDialog(): void
  setSide(side: SidePanel | null): void
  setLightbox(lightbox: Lightbox | null): void
  setReplyTo(message: Message | null): void
  setSelection(ids: string[] | null): void
  toggleDeleted(id: string): void
  showAllDeleted(all: boolean): void
  setEditing(message: Message | null): void
  showToast(text: string, options?: Partial<Pick<Toast, 'tone' | 'undo' | 'action'>>): void
  dismissToast(): void
  /** Takes back the last thing that offered Undo, also when its message is gone. */
  undoLast(): void
  setInboxHidden(hidden: boolean): void
  setCursor(key: string | null): void
  moveCursor(delta: 1 | -1): void
  openCursor(): void
  /** Adds a chat to the selection or takes it out; with range, everything from the cursor to it. */
  select(key: string, range?: boolean): void
  clearSelection(): void
  /** Opens a chat with these files in its message field. Nothing is sent. */
  dropFiles(key: string, files: File[], chatId?: string): void
  goBack(): void
  goForward(): void
  openNextUnread(): void
  closeOverlays(): boolean

  setTheme(mode: ThemeMode): void
  toggleTheme(): void
  /** Keeps the chats of an account out of All chats, or puts them back. */
  toggleAccountHidden(accountId: string): void
  /** Takes the button of an account out of the side bar, or puts it back. */
  toggleRailHidden(accountId: string): void
  setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void
  setChatPref(key: string, patch: ChatPrefs): void
  toggleIncognito(key?: string): void
  /** Read privately in every chat that has no choice of its own. */
  setPrivateByDefault(on: boolean): void
  setDraft(key: string, text: string): void

  openConversation(key: string, how?: 'history', jumping?: boolean): void
  /** Back to the empty pane. Returns false when no chat was open or the window is for one chat. */
  closeConversation(): boolean
  /** `jumping` is for a jump to a message: what is new is not read by getting there. */
  openChat(chatId: string, jumping?: boolean): void
  /** Opens the conversation of a search hit and pages back until the message is loaded. */
  openMessage(message: Pick<Message, 'id' | 'chat_id'>): Promise<void>
  /** Shows the first message of a day in the open chat, or the first one after it. */
  openDate(day: number): Promise<void>
  openReminder(reminder: Reminder): Promise<void>
  clearHighlight(): void
  /** Adds chats the store does not know yet, such as archived search results. */
  adoptChats(chats: Chat[]): void
  loadTimeline(key: string): Promise<void>
  /** Loads the messages of a chat that is about to open. */
  preloadTimeline(key: string): void
  loadOlder(key: string): Promise<void>
  /** The page before or after what the old window shows. */
  loadPast(newer: boolean): Promise<void>
  /** Leaves the old messages for the newest ones. */
  toLatest(): void
  /** The end of the timeline is on the screen: what was new there is read now. */
  sawLatest(): void
  /** Fetches messages from the network that are older than what is stored here. */
  loadHistory(key: string): Promise<void>
  /** Gets one batch of older messages from the network, without showing them in the timeline yet. */
  fetchHistory(key: string): Promise<void>
  markConversationRead(key: string): void
  /** The settings are in: tells what was read until then, the way they say. */
  settingsIn(): void
  /** Loads who has read what in the group chats of a conversation. */
  loadReceipts(chatIds: string[]): void
  sendText(chatId: string, text: string, out?: Partial<Outgoing>): Promise<void>
  sendFile(
    chatId: string,
    file: File,
    caption?: string,
    out?: Partial<Outgoing>,
    options?: FileOptions,
  ): Promise<void>
  sendSticker(chatId: string, sticker: Attachment): Promise<void>
  sendPoll(
    chatId: string,
    poll: { question: string; options: string[]; multiple: boolean },
    out?: Partial<Outgoing>,
  ): Promise<void>
  sendLocation(chatId: string, place: GeoLocation): Promise<void>
  sendContacts(chatId: string, contacts: ContactCard[]): Promise<void>
  forward(message: Message, chatIds: string[]): Promise<void>
  vote(message: Message, answers: string[]): Promise<void>
  retrySend(message: Message): Promise<void>
  /** Takes back a message that has not gone out yet; the text returns to the composer. */
  undoSend(txn?: string): boolean
  flushHeld(): void
  toggleBookmark(message: Message): Promise<void>
  editMessage(message: Message, text: string): Promise<void>
  deleteMessage(message: Message): Promise<void>
  toggleReaction(message: Message, key: string): Promise<void>
  setTyping(chatId: string, typing: boolean): void
  /** Gets a chat ready for sending, before there is something to send. */
  prepareChat(chatId: string): void
  /** Says that the user looks at a chat, or no longer does. */
  setViewing(chatId: string, viewing: boolean): void

  archive(key?: string): void
  unarchive(key?: string): void
  togglePin(key?: string): void
  snooze(until: number, key?: string): void
  unsnooze(key?: string): void
  markUnread(key?: string): void
  /** Says that a chat needs no answer, until somebody writes again. */
  markDone(key?: string): void
  toggleMute(key?: string): void
  toggleLowPriority(key?: string): void
  archiveRead(): void
  /** Marks the current list as read, or the conversations confirmed across all tabs. */
  readAll(keys?: ReadonlySet<string>): void
  /** Changes every selected chat that is still in the list, then ends the selection. */
  changeSelected(change: 'archive' | 'read' | 'mute'): void
  /** Runs a change on the network and puts the resulting chat in place. */
  changeChat(run: Promise<Chat>, done?: string): Promise<boolean>
  removeChat(run: Promise<void>, chatId: string, done: string): Promise<void>
  patchChats(chatIds: string[], patch: ChatPatch): Promise<void>

  /** Loads the status updates of the last day and asks Instagram for new stories. */
  loadStatuses(): Promise<void>
  /** Loads only the updates that are stored here. */
  readStatuses(): Promise<void>
  /** Remembers until when the updates of people were looked at. The core tells the networks. */
  seeStatuses(seen: Record<string, number>): void
  /** Shows the updates of one network on the Status page, or of all with null. */
  setStatusNetwork(network: NetworkID | null): void
  /** Takes over what was looked at elsewhere, such as on the phone. */
  adoptStatusSeen(seen: Record<string, number>): void

  mergeContacts(contactIds: string[]): Promise<void>
  unmerge(contactId: string, identity: { account_id: string; remote_id: string }): Promise<void>
  dismissSuggestion(id: string): Promise<void>
  reconnectAccount(id: string): Promise<void>
  removeAccount(id: string): Promise<void>

  /** With an account it does something more for that one, instead of adding one. */
  startLogin(network: NetworkID, flowId: string, accountId?: string, aside?: boolean): Promise<void>
  submitLogin(body: {
    fields?: Record<string, string>
    cookies?: Record<string, string>
  }): Promise<void>
  followLogin(signal: AbortSignal): Promise<void>
  /** Opens the site of the network in a window, and sends on what comes back. */
  signInOnSite(): Promise<void>
  cancelLogin(): Promise<void>
  /** The sign-in page closed: a sign-in that needs nothing more from it goes on, any other stops. */
  leaveLogin(): Promise<void>
  /** The sign-in page is there again and shows how it goes. */
  returnToLogin(): void
  finishLogin(): Promise<void>

  loadAgentRequests(): Promise<void>
  agentRequestChanged(request: AgentRequest): void
  acceptAgentLogin(request: AgentRequest): Promise<void>
  answerAgent(
    request: AgentRequest,
    status: 'accepted' | 'done' | 'declined',
    accountId?: string,
  ): Promise<AgentRequest>
  endAgentLogin(request: AgentRequest): void
}

export type AppState = DataState & UiState & Actions & MailActions
