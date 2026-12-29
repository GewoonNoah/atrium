/** Contract between the main process, the preload bridge and the renderer. */

import type { Language } from './languages'

export interface CalendarEvent {
  title: string
  notes: string
  start: number
  /** Without it the appointment takes an hour. */
  end?: number
  /** For an appointment of whole days, in place of the times: "2026-12-24", both included. */
  days?: { first: string; last: string }
  place?: string
}

export interface CoreConnection {
  baseUrl: string
  token: string
  /** Opens media URLs only; the page puts this one in <img> and <video> addresses. */
  mediaToken?: string
  version: string
  /** The core runs on made-up chats, for a person who looks around first. */
  sample?: boolean
}

export type CoreStatus =
  | { state: 'starting' }
  | { state: 'ready'; connection: CoreConnection }
  | { state: 'restarting'; attempt: number; reason: string }
  | { state: 'failed'; message: string }

export interface CookieSource {
  type: 'cookie' | 'local_storage' | 'request_header' | 'request_body' | 'redirect_url' | 'special'
  name: string
  cookie_domain?: string
  request_url_regex?: string
}

export interface CookieField {
  id: string
  required: boolean
  sources: CookieSource[]
}

export interface LoginWindowParams {
  url: string
  userAgent?: string
  waitForUrlPattern?: string
  extractJs?: string
  fields: CookieField[]
}

export type LoginWindowResult =
  { ok: true; values: Record<string, string> } | { ok: false; cancelled: boolean; error?: string }

export interface NotifyPayload {
  title: string
  body: string
  /** What a click opens. */
  chatId: string
  /** One that is shown with the same tag makes place for this one (noticeTag.ts). Without it, that is the chat. */
  tag?: string
  /** A picture as a PNG data address, such as the photo of who wrote. */
  icon?: string
  /** The photo that somebody sent, whole, as a JPEG data address. */
  photo?: string
}

/** Settings that belong to the computer instead of the window. */
export interface DesktopSettings {
  /** Keep running in the system tray when the window closes. */
  tray: boolean
  openAtLogin: boolean
  /** Electron accelerator that shows Atrium from anywhere; empty is off. */
  globalHotkey: string
  /** http, https or socks5 URL; empty follows the system. */
  proxy: string
  /** The keyring cannot open the proxy, so Atrium stays offline. Only to read. */
  proxyLocked: boolean
  /** Check for updates by itself, download them and install them once nobody is there. */
  autoUpdate: boolean
  /** Also offer betas. Without it only stable versions, also to someone who runs a beta now. */
  betaUpdates: boolean
  /** Screenshots, recordings and shared screens show nothing of Atrium. Not on Linux. */
  hideFromCapture: boolean
}

/** A conversation in T3 Code. */
export interface T3Thread {
  id: string
  environment: string
  title: string
  project: string
}

export type SecretName = 'ai' | 'giphy'

export interface AiChatParams {
  baseUrl: string
  model: string
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
  /** A model on this computer or in its network: it never gets the key of the AI service. */
  own?: boolean
  /** A suggestion while somebody writes: a short answer is enough. */
  soon?: boolean
}

/** A question for the Claude Code that the person installed on this computer. */
export interface AiClaudeParams {
  model: string
  instruction: string
  text: string
  /** A suggestion while somebody writes: the next question gets a program that already runs. */
  soon?: boolean
  /** Which sign-in to use, by the name of its folder; empty for the one it uses by itself. */
  folder?: string
}

export interface ClaudeState {
  installed: boolean
  signedIn: boolean
  /** Such as "pro" or "max"; empty when it is not known or not a plan. */
  plan: string
  /** The name of the folder with the sign-in that this is about; empty for one somewhere else. */
  folder: string
  /** All of those in the home folder, for a person with more than one sign-in. */
  folders: string[]
}

export interface AiTranscribeParams {
  baseUrl: string
  model: string
  /** A media URL of the core. */
  mediaUrl: string
}

/** The model that turns speech into text on this computer. */
export type SpeechState =
  | { status: 'none'; error?: string }
  | { status: 'downloading'; percent: number }
  | { status: 'ready' }

/** Something that was just said, to turn into text. */
export interface AiHearParams {
  baseUrl: string
  model: string
  audio: ArrayBuffer
  language: 'en' | 'nl'
  /** Names of contacts, so it hears them right. Only when the person lets them go to the service. */
  names?: string[]
}

export interface Gif {
  id: string
  title: string
  /** Small preview as a data URL. Empty until it is fetched, see `from`. */
  preview: string
  /** Where GIPHY has the preview, when it is not here yet. */
  from?: string
  width: number
  height: number
}

export interface BackupParams {
  password: string
  /** Photos, videos and files too. */
  media: boolean
}

export interface BackupResult {
  path: string
  bytes: number
}

/** Where updating stands. `auto` is the "Update automatically" switch. */
export type UpdateState = { auto: boolean } & (
  | { status: 'idle' | 'checking' | 'current' }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready' | 'installing'; version: string }
  /** This copy cannot replace itself: a person downloads the new one. */
  | {
      status: 'available'
      version: string
      reason: 'msi' | 'portable' | 'deb' | 'location' | 'development'
    }
  | { status: 'error'; message: string; version?: string }
)

/** A mailbox that runs in the web page of its provider. */
export interface MailWebBox {
  id: string
  name: string
  provider: 'outlook' | 'outlook-live' | 'gmail-web' | 'owa'
  url: string
  /** The mailbox whose sign-in this one uses: its own id, or that of another for a shared mailbox. */
  session: string
  /** The address that signs in; for a shared mailbox that of the person. */
  account?: string
}

/** A login in 1Password that fits the page of a mailbox. */
export interface SignInOption {
  ref: string
  title: string
  username: string
}

export interface SignInChoices {
  options: SignInOption[]
  /** The one that is the mailbox itself, when there is exactly one: no need to ask. */
  auto: string | null
}

/** Where the page goes in the window, in CSS pixels of the renderer. */
export interface MailWebBounds {
  x: number
  y: number
  width: number
  height: number
}

/** The folders that a job can look in, whatever the page calls them. */
export type MailWebPlace = 'inbox' | 'sent' | 'drafts' | 'archive' | 'junk' | 'trash'

/** Where a message was seen. */
export interface MailWebNear {
  text?: string
  folder?: MailWebPlace
  path?: string
  subject?: string
  /** The part of the inbox that it is in, when there are two. */
  tab?: 'focused' | 'other'
}

/** Something to do in the page of a web mailbox, from the core ("mail.job"). */
export interface MailWebJob {
  id: string
  mailbox_id: string
  action:
    | 'list'
    /** The start of the inbox, each part of it on its own: `{parts}`. */
    | 'recent'
    /** Opens the page out of sight, because somebody is writing a mail. */
    | 'warm'
    | 'search'
    | 'folders'
    | 'read'
    | 'send'
    | 'draft'
    | 'archive'
    | 'trash'
    | 'unread'
    | 'seen'
    | 'star'
    | 'unstar'
    | 'move'
    | 'pictures'
    | 'file'
  text?: string
  key?: string
  /** The folder to move to, by its whole key. Without it `folder` says which: inbox or junk. */
  to?: string
  /** Which file of the mail of `key` to get. */
  name?: string
  /** Inline pictures in this message of the conversation. */
  cids?: string[]
  /** Several mails to archive, throw away, move or mark at once, instead of `key`. */
  keys?: { key: string; near?: MailWebNear }[]
  /** Reads the whole conversation of `key`, with the text as the sender made it. */
  whole?: boolean
  limit?: number
  /** Where to list or search. Without it: the inbox, and a search goes through all folders. */
  folder?: MailWebPlace
  /** Any other folder, by the key of it or only its name. */
  path?: string
  /** Where the message of `key` was seen, to find it again when it is not in the inbox. */
  near?: MailWebNear
  /** For an answer to the message of `key`: to everybody, not only to the sender. */
  reply_all?: boolean
  /** Sends the message of `key` on instead. The page takes its files along; `with` has their names. */
  forward?: boolean
  with?: string[]
  /** The text of the mail with its formatting, and the pictures in it, as with a signature. */
  body?: MailWebNode[]
  body_pictures?: NonNullable<MailWebJob['pictures']>
  /** Goes under a new mail or an answer when the page puts no signature there by itself. */
  signature?: string
  /** A logo or photo in it. The line `[image: name]` of the signature says where it goes. */
  picture?: { name: string; type: string; width: number; data: string }
  /**
   * The same signature with its formatting: texts, and lists with the name of an element, its
   * attributes and what is in it. A line `[image: name]` in there is one of `pictures`.
   */
  formatted?: MailWebNode[]
  pictures?: { name: string; type: string; width: number; data: string; link?: string }[]
  /** The mail has to go out with this signature, or without one, whatever the page puts there. */
  own_sign?: boolean
  /** The signature of the page may stay when it says the same. */
  keep_sign?: boolean
  /** Nobody waits for it: a whole folder for the archive. It stops when somebody needs a page. */
  quiet?: boolean
  /** A person is waiting for the top of a folder, including whether it is complete. */
  check?: boolean
  mail?: {
    to: { name?: string; email: string }[]
    cc: { name?: string; email: string }[]
    bcc: { name?: string; email: string }[]
    subject: string
    text: string
    /** `data` is base64. */
    files?: { name: string; type: string; data: string }[]
  }
}

export type MailWebNode = string | [string, Record<string, string>, ...MailWebNode[]]

/** What to start with a message that opens in the page. */
export type MailWebAnswer = 'reply' | 'replyAll' | 'forward'

/** One mail of a conversation, with its text as the sender made it: never safe to show like that. */
export interface MailWebPart {
  id: string
  from: { name: string; email: string }
  to: { name: string; email: string }[]
  cc: { name: string; email: string }[]
  /** 0 when it is not known. */
  date: number
  subject: string
  snippet: string
  html: string
  text: string
  draft: boolean
  unread: boolean
  files: { name: string; type: string; size: number }[]
}

/** The answer to a job that reads a whole conversation, the oldest mail first. */
export interface MailWebWhole {
  subject: string
  parts: MailWebPart[]
}

/** A picture inside a mail, in base64. `cid` is what the text of the mail calls it. */
export interface MailWebPicture {
  cid: string
  type: string
  data: string
}

/** A file of a mail, in base64. */
export interface MailWebFile {
  name: string
  type: string
  data: string
}

/** The answer to a job that changes several mails. `left` without an error: there was no time. */
export interface MailWebChanged {
  done: string[]
  left: string[]
  error?: string
}

/** The answer to a job that pressed Send without seeing what came of it: it may have been sent. */
export interface MailWebDoubt {
  maybeSent: true
  error: string
}

/** A folder as the page of a web mailbox shows it. */
export interface MailWebFolder {
  /** What to give back to open it: in Outlook its name after those of the folders it is in. */
  key: string
  name: string
  unread: number
  /** 0 for the folders at the top, 1 for one inside, and so on. */
  depth: number
  selected: boolean
  /** How many mails are in it, when the page says so. */
  total?: number
  /** What is in these is thrown away, so it is not in the archive. */
  role?: 'junk' | 'trash'
  /** Only for a folder with folders inside: whether the page shows those. */
  open?: boolean
}

/** What to do with a folder: show its mail, or show or hide the folders inside. */
export type MailWebFolderChange = 'open' | 'expand' | 'collapse'

export interface MailWebState {
  id: string
  /** asleep: no page in memory. signed_out: the sign-in page shows. */
  status: 'asleep' | 'loading' | 'ready' | 'signed_out' | 'failed'
  /** null when the page does not show it (yet). */
  unread: number | null
  /** The folders at the last look. They stay while the page sleeps. */
  folders?: MailWebFolder[]
}

/** The start of the inbox as the page of a web mailbox shows it, newest first. */
export interface MailWebRecent {
  id: string
  /** Outlook can split the inbox in two; otherwise empty. */
  tab: 'focused' | 'other' | ''
  /** All there is, and not only the start. */
  complete: boolean
  messages: {
    key: string
    from: string
    subject: string
    snippet: string
    /** 0 when the page has it in a way that Atrium does not understand. */
    date: number
    unread: boolean
    /** Has attachments. Missing when the page does not tell. */
    files?: boolean
    /** Has a flag of Outlook. Missing when the page does not tell. */
    starred?: boolean
  }[]
}

/** The photo of somebody, as the page of a web mailbox loaded it for itself. */
export interface MailWebPhoto {
  email: string
  /** In base64. Empty when the page heard that there is none. */
  data: string
}

export interface MailWebPhotos {
  id: string
  photos: MailWebPhoto[]
}

export interface MailWebSettings {
  /** How many pages stay in memory at the same time, 1 to 10; 0 lets the memory of the computer decide. */
  awake: number
  /** Look for new mail in sleeping mailboxes every so many minutes; 0 is never. */
  checkMinutes: number
}

/** What a person shares with Atrium from another program. A problem says why there are no files. */
export interface SharedFiles {
  files: { name: string; type: string; data: Uint8Array<ArrayBuffer> }[]
  problem?: string
}

export type ThemeMode = 'system' | 'light' | 'dark'

/** All "#rrggbb". */
export interface WindowColors {
  page: string
  symbols: string
}

/** A screen or window that can be shared in a call. */
export interface ShareSource {
  id: string
  kind: 'screen' | 'window'
  name: string
  /** What is on it now, as a data address. Empty when it could not be seen. */
  picture: string
}

/** Where this computer is, with how far off that can be in meters. */
export interface FoundPlace {
  lat: number
  lng: number
  accuracy: number
}

/**
 * A place, or why there is none: the person said no, there are too few Wi-Fi networks to go by, or
 * nobody knows. With `ask-system` the page may ask the system for it now.
 */
export type WhereAmI = FoundPlace | 'no' | 'ask-system' | 'no-wifi' | 'unknown'

/** Given to the page when the system manages the windows, so it draws no title bar. */
export const NO_TITLE_BAR = '--atrium-no-title-bar'

export interface AtriumBridge {
  platform: string
  /** False where the system manages the windows, such as on Hyprland. */
  titleBar: boolean
  getAppVersion(): Promise<string>
  getConnection(): Promise<CoreConnection>
  restartCore(): Promise<void>
  /** Starts the core again with made-up chats, or with the person's own data. Not kept after a restart. */
  setSample(on: boolean): Promise<void>
  onCoreStatus(listener: (status: CoreStatus) => void): () => void
  openLoginWindow(params: LoginWindowParams): Promise<LoginWindowResult>
  setBadgeCount(count: number): void
  /**
   * What can be shared in a call, with pictures only when asked, as those can take seconds. Null when the system itself asks that. Not in an older desktop
   * shell, which cannot share.
   */
  shareSources?(pictures: boolean): Promise<ShareSource[] | null>
  /** The next request for a screen gets this one. Only once, and not for long. */
  chooseShare?(id: string): Promise<void>
  /** Asks the person whether Atrium may look up where they are, and does. Not in an older desktop shell. */
  whereAmI?(): Promise<WhereAmI>
  /** Whether somebody uses this computer now, also when they work in another app. */
  atComputer(): Promise<boolean>
  /** The computer was locked or went to sleep. Not in an older desktop shell. */
  onComputerLock?(listener: () => void): () => void
  /** Atrium is behind its passcode: documents in a window of their own go out of sight as well. */
  setLocked?(on: boolean): void
  /** Something goes on that a restart would break off. Not in an older desktop shell. */
  setBusy?(on: boolean): void
  /** Whether this Mac can ask for a finger. Not in an older desktop shell. */
  canTouchId?(): Promise<boolean>
  /** Asks for a finger. False when it is not the right one, or the person stops. */
  askTouchId?(): Promise<boolean>
  /** Whether this window is the one in front, also while a page of a mailbox in it has the keys. */
  inFront(): Promise<boolean>
  /**
   * Whether this window is in front with the mouse on it, also on its title bar or on the page of a
   * mailbox, and somebody uses the computer. Not in an older desktop shell.
   */
  mouseHere?(): Promise<boolean>
  setTheme(mode: ThemeMode): void
  /** The colours of the page, for the window itself and its buttons on Windows and Linux. */
  setWindowColors?(colors: WindowColors): void
  /**
   * The icon of Atrium in other colours: a PNG as a data URL for each size, or null for the one it
   * comes with. Not in an older desktop shell.
   */
  setAppIcon?(pictures: Record<number, string> | null): void
  /** The language of the tray, the Mac menu and native dialogs. */
  setLanguage(language: Language): void
  notify(payload: NotifyPayload): void
  /** Takes a notification away, or all those of a chat. Not in an older desktop shell. */
  clearNotification?(tag: string): void
  /** Puts text on the clipboard. The web page itself can only do that while its window is in front. */
  copyText(text: string): void
  /** Scales the whole window; 1 is normal. */
  setZoom(factor: number): void
  /** Shows one conversation in its own window. */
  openChatWindow(key: string): void
  /** Opens a window with all of Atrium, that starts at this place. Not in an older desktop shell. */
  openPageWindow?(place: PagePlace): void
  getDesktopSettings(): Promise<DesktopSettings>
  /** Applies the change and returns the settings as they are now. Rejects with a readable reason. */
  setDesktopSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings>
  /** Opens a locked proxy again. `proxyLocked` in the answer tells whether that worked. */
  retryProxy(): Promise<DesktopSettings>
  hasSecret(name: SecretName): Promise<boolean>
  /**
   * Stores a key encrypted by the operating system; an empty value removes it. An AI key is bound
   * to the origin of `address` and is refused for any other address.
   */
  setSecret(name: SecretName, value: string, address?: string): Promise<void>
  /** Moves a key to the always-on Atrium that the chats come from, and forgets it here. */
  shareSecret(name: SecretName, address?: string): Promise<void>
  aiChat(params: AiChatParams): Promise<string>
  /** The names of the models that a program on this computer or in its network has. */
  aiModels(baseUrl: string): Promise<string[]>
  aiClaude(params: AiClaudeParams): Promise<string>
  /** Whether Claude Code is here and signed in. `fresh` looks again. */
  claudeState(fresh?: boolean, folder?: string): Promise<ClaudeState>
  aiTranscribe(params: AiTranscribeParams): Promise<string>
  getSpeechState(): Promise<SpeechState>
  onSpeechState(listener: (state: SpeechState) => void): () => void
  /** Gets the speech model. How it goes is in the state. */
  downloadSpeech(): Promise<void>
  /** Stops a download, or removes the model from this computer. */
  removeSpeech(): Promise<void>
  /**
   * Turns speech into text on this computer: one channel, 16,000 samples per second. Without any
   * samples it only gets the model ready. `heard` gets the text up to now, each time there is more
   * of it. `latin` leaves out words in other alphabets, and `names` are ones to expect.
   */
  transcribeHere(
    samples: Float32Array,
    heard?: (sofar: string) => void,
    latin?: boolean,
    names?: string[],
  ): Promise<string>
  /** Turns something that was said into text. */
  aiHear(params: AiHearParams): Promise<string>
  /** Keeps this window awake for hands-free. False when another app has the key to talk. */
  setHandsfree(on: boolean): Promise<boolean>
  /** The key to talk was pressed, in any app. */
  onTalk(listener: () => void): () => void
  /** Trending GIFs for an empty query. The previews come one by one, with gifPreview. */
  searchGifs(query: string): Promise<Gif[]>
  gifPreview(from: string): Promise<string>
  /** With `video` it is an MP4, when GIPHY has one. */
  downloadGif(id: string, video?: boolean): Promise<ArrayBuffer>
  /** Asks for a folder and saves core media there. Returns how many files were saved, or null when cancelled. */
  saveMedia(files: { url: string; name: string }[]): Promise<number | null>
  /** Shows a PDF, Word, Excel, csv or text file of a chat or a mail in a window of its own. */
  openFile(file: { url: string; name: string }): Promise<void>
  /** Prepares such a file, but no PDF, for a frame in the viewer and gives the address of that frame. */
  showFile(file: { url: string; name: string }): Promise<string>
  /** Escape was pressed while such a frame had the keys. */
  onLeaveFile(listener: () => void): () => void
  /** Hands an appointment to the calendar app of the computer, which asks before it saves it. */
  openEvent(event: CalendarEvent): Promise<void>
  /** Whether T3 Code is on this computer. */
  t3Installed(): Promise<boolean>
  /** The threads of T3 Code on this computer, last opened first. */
  t3Threads(): Promise<T3Thread[]>
  /** Puts a copy of core media where T3 Code can read it and gives the paths. */
  t3Files(files: { url: string; name: string }[]): Promise<string[]>
  /** Opens T3 Code with this text in the message box of a thread, or of a new one. Sends nothing. */
  t3Open(prompt: string, thread: T3Thread | null): Promise<void>
  /** Asks where to save an encrypted backup and makes it; null when cancelled. */
  makeBackup(params: BackupParams): Promise<BackupResult | null>
  /** Asks for a backup file, checks it and asks to confirm. True when it takes the place of everything. */
  restoreBackup(password: string): Promise<boolean>
  getUpdateState(): Promise<UpdateState>
  onUpdateState(listener: (state: UpdateState) => void): () => void
  /** Looks for a newer version now and downloads it when this copy can install it. */
  checkForUpdate(): Promise<void>
  /** Restarts into the downloaded version. */
  installUpdate(): Promise<void>
  /** Opens the download of the newer version in the browser. */
  openUpdateDownload(): Promise<void>
  onNotificationClick(listener: (chatId: string) => void): () => void

  /** The web mailboxes there are. One that is gone loses its page and its sign-in. */
  mailWebSync(boxes: MailWebBox[], settings: MailWebSettings): Promise<void>
  /** Puts the page of a mailbox in the window at this place, above the renderer. */
  mailWebShow(id: string, bounds: MailWebBounds): void
  /** Someone points at a mailbox: its page can start loading. */
  mailWebSoon?(id: string): void
  /** Takes the page out of the window; it stays in memory. */
  mailWebHide(): void
  mailWebAction(id: string, action: 'reload' | 'home' | 'back'): void
  /** Opens a folder in the page of a mailbox, as soon as that is ready. False when it cannot. */
  mailWebFolder(id: string, key: string, change?: MailWebFolderChange): Promise<boolean>
  /** The logins in 1Password that fit the page of a mailbox. Rejects with a readable reason. */
  mailWebLogins(id: string, address: string): Promise<SignInChoices>
  /** Signs in on the page with one of them, through the 1Password app. */
  mailWebSignIn(id: string, ref: string): Promise<'done' | 'partly' | 'stuck' | 'passkey'>
  /** Opens one message in the page of a mailbox, as soon as that is shown, and starts an answer. */
  mailWebOpen(
    id: string,
    key: string,
    folder?: string,
    subject?: string,
    answer?: MailWebAnswer,
  ): void
  /** Looks for new mail in all web mailboxes now. */
  mailWebCheck(): void
  /** Forgets the sign-in of a mailbox on this computer. */
  mailWebSignOut(id: string): Promise<void>
  /** Does a job in the page and gives what came out, or a MailWebDoubt. Rejects with a readable reason. */
  mailWebRun(job: MailWebJob): Promise<unknown>
  /** How they are now, for a window that opened later. */
  mailWebStates?(): Promise<MailWebState[]>
  onMailWebState(listener: (state: MailWebState) => void): () => void
  onMailWebRecent(listener: (recent: MailWebRecent) => void): () => void
  onMailWebPhotos?(listener: (photos: MailWebPhotos) => void): () => void
  /** Someone clicked an email address in another program: the mailto: address. */
  onMailto(listener: (url: string) => void): () => void
  /**
   * Whether mailto: links open in Atrium. With `choose` it asks the system for that first: only
   * after a person said so. The system can refuse, so look at the answer.
   */
  mailtoDefault(choose: boolean): Promise<boolean>
  /** Someone shared files from another program. */
  onShared(listener: (shared: SharedFiles) => void): () => void
}

/** What a window opens with: a page, and the chat or mail that is open there. */
export interface PagePlace {
  view: string
  key?: string
}

export const IPC = {
  getConnection: 'atrium:get-connection',
  getAppVersion: 'atrium:get-app-version',
  restartCore: 'atrium:restart-core',
  setSample: 'atrium:set-sample',
  coreStatus: 'atrium:core-status',
  openLoginWindow: 'atrium:open-login-window',
  setBadgeCount: 'atrium:set-badge-count',
  shareSources: 'atrium:share-sources',
  chooseShare: 'atrium:choose-share',
  whereAmI: 'atrium:where-am-i',
  atComputer: 'atrium:at-computer',
  inFront: 'atrium:in-front',
  mouseHere: 'atrium:mouse-here',
  computerLock: 'atrium:computer-lock',
  setLocked: 'atrium:set-locked',
  setBusy: 'atrium:set-busy',
  canTouchId: 'atrium:can-touch-id',
  askTouchId: 'atrium:ask-touch-id',
  setTheme: 'atrium:set-theme',
  setWindowColors: 'atrium:set-window-colors',
  setAppIcon: 'atrium:set-app-icon',
  setLanguage: 'atrium:set-language',
  notify: 'atrium:notify',
  clearNotification: 'atrium:clear-notification',
  copyText: 'atrium:copy-text',
  notificationClick: 'atrium:notification-click',
  openChatWindow: 'atrium:open-chat-window',
  openPageWindow: 'atrium:open-page-window',
  getDesktopSettings: 'atrium:get-desktop-settings',
  setDesktopSettings: 'atrium:set-desktop-settings',
  retryProxy: 'atrium:retry-proxy',
  hasSecret: 'atrium:has-secret',
  setSecret: 'atrium:set-secret',
  shareSecret: 'atrium:share-secret',
  aiChat: 'atrium:ai-chat',
  aiModels: 'atrium:ai-models',
  aiClaude: 'atrium:ai-claude',
  claudeState: 'atrium:claude-state',
  aiTranscribe: 'atrium:ai-transcribe',
  getSpeechState: 'atrium:get-speech-state',
  speechState: 'atrium:speech-state',
  downloadSpeech: 'atrium:download-speech',
  removeSpeech: 'atrium:remove-speech',
  transcribeHere: 'atrium:transcribe-here',
  speechSofar: 'atrium:speech-sofar',
  aiHear: 'atrium:ai-hear',
  setHandsfree: 'atrium:set-handsfree',
  talk: 'atrium:talk',
  searchGifs: 'atrium:search-gifs',
  gifPreview: 'atrium:gif-preview',
  downloadGif: 'atrium:download-gif',
  saveMedia: 'atrium:save-media',
  openFile: 'atrium:open-file',
  showFile: 'atrium:show-file',
  leaveFile: 'atrium:leave-file',
  openEvent: 'atrium:open-event',
  t3Installed: 'atrium:t3-installed',
  t3Threads: 'atrium:t3-threads',
  t3Files: 'atrium:t3-files',
  t3Open: 'atrium:t3-open',
  makeBackup: 'atrium:make-backup',
  restoreBackup: 'atrium:restore-backup',
  getUpdateState: 'atrium:get-update-state',
  updateState: 'atrium:update-state',
  checkForUpdate: 'atrium:check-for-update',
  installUpdate: 'atrium:install-update',
  openUpdateDownload: 'atrium:open-update-download',
  mailWebSync: 'atrium:mail-web-sync',
  mailWebShow: 'atrium:mail-web-show',
  mailWebSoon: 'atrium:mail-web-soon',
  mailWebHide: 'atrium:mail-web-hide',
  mailWebAction: 'atrium:mail-web-action',
  mailWebFolder: 'atrium:mail-web-folder',
  mailWebLogins: 'atrium:mail-web-logins',
  mailWebSignIn: 'atrium:mail-web-sign-in',
  mailWebSignOut: 'atrium:mail-web-sign-out',
  mailWebRun: 'atrium:mail-web-run',
  mailWebStates: 'atrium:mail-web-states',
  mailWebState: 'atrium:mail-web-state',
  mailWebOpen: 'atrium:mail-web-open',
  mailWebCheck: 'atrium:mail-web-check',
  mailWebRecent: 'atrium:mail-web-recent',
  mailWebPhotos: 'atrium:mail-web-photos',
  mailto: 'atrium:mailto',
  mailtoDefault: 'atrium:mailto-default',
  shared: 'atrium:shared',
} as const
