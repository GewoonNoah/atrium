/** The mail part of the core API. Times are Unix milliseconds. */

import type { MailWebPhoto, MailWebRecent } from '@shared/ipc'

export type MailProvider =
  'gmail' | 'imap' | 'microsoft' | 'outlook' | 'outlook-live' | 'gmail-web' | 'owa' | (string & {})

export interface MailServer {
  host: string
  port: number
  security: 'tls' | 'starttls' | 'none'
}

export interface Mailbox {
  id: string
  /** imap: the core reads and sends. web: the page of the provider, in the app. */
  kind: 'imap' | 'web'
  provider: MailProvider
  name: string
  /** The name that people who get mail from it see. Without one only the address. */
  sender?: string
  email: string
  color?: string
  /** A small square picture as a data address, instead of the letters. */
  logo?: string
  /** The logo for dark themes. Without one `logo` is good there too. */
  logo_dark?: string
  position: number
  /** The group it is in, in the list of mailboxes. */
  group?: string
  username?: string
  imap?: MailServer
  smtp?: MailServer
  url?: string
  /** The mailbox whose sign-in this one uses: a shared mailbox. */
  session_of?: string
  notify: boolean
  state: 'connecting' | 'connected' | 'needs_password' | 'offline' | 'web'
  error?: string
  unread: number
  /** What the page of a web mailbox counts, with what is snoozed in Atrium. */
  page_unread?: number
  secret_in?: 'keychain' | 'file'
}

export interface NewMailbox {
  provider: MailProvider
  email: string
  name?: string
  sender?: string
  username?: string
  password?: string
  imap?: MailServer
  smtp?: MailServer
  url?: string
  session_of?: string
}

export interface MailboxPatch {
  name?: string
  sender?: string
  color?: string
  /** A PNG, JPEG or GIF in base64; empty takes it away. */
  logo?: string
  /** The place in the list, from 0. */
  position?: number
  /** Empty takes it out of its group. */
  group?: string
  notify?: boolean
  password?: string
}

export type MailRole = 'inbox' | 'sent' | 'drafts' | 'archive' | 'junk' | 'trash'

export interface MailFolder {
  id: string
  mailbox_id: string
  name: string
  role?: MailRole
  unread: number
  total: number
}

export interface MailAddress {
  name?: string
  email: string
}

/** The logo of the organisation behind a mail domain, from its own site. */
export interface MailSenderLogo {
  site: string
  logo: string
  /** For dark themes. Without one `logo` is good there too. */
  logo_dark?: string
}

/** The photo that an organisation has of somebody in Microsoft 365. */
export interface MailSenderPhoto {
  email: string
  /** Empty when there is none any more. */
  photo: string
}

export interface MailSenderLogos {
  /** The site of each domain that was asked for. */
  sites: Record<string, string>
  logos: MailSenderLogo[]
}

export interface MailAttachment {
  part: string
  name: string
  type: string
  size: number
  inline?: boolean
}

export interface MailMessage {
  id: string
  mailbox_id: string
  folder_id: string
  subject: string
  from: MailAddress
  to?: MailAddress[]
  cc?: MailAddress[]
  /** Only of a draft or your own mail. */
  bcc?: MailAddress[]
  reply_to?: MailAddress[]
  date: number
  snippet: string
  unread: boolean
  starred: boolean
  answered?: boolean
  has_files: boolean
  /** From a mailing list or a newsletter. */
  list?: boolean
  /** Until when it is out of the inbox. */
  snoozed_until?: number
  /** In a web mailbox: there is only what the list in its page shows. */
  web?: boolean
  /** In which folder of the web mailbox a search found it: "Inbox > Clients > Ann". */
  folder?: string
  /** When it came back to the inbox after it was put off; its place in the list follows that. */
  returned_at?: number
}

/** A message with its text. */
export interface MailBody extends MailMessage {
  text?: string
  has_html?: boolean
  attachments?: MailAttachment[]
  /** The HTML has pictures from the internet, which tell the sender that the mail was opened. */
  remote_images: boolean
  /** It is with the junk, where those pictures wait for a click. */
  junk?: boolean
  /** In a web mailbox: pictures inside the mail that only its page can show. */
  hidden_pictures?: boolean
}

export interface MailPage {
  messages: MailMessage[]
  more: boolean
}

/** A mailbox where a search did not work, and why. */
export interface MailUnsearched {
  mailbox_id?: string
  name: string
  error: string
}

export interface MailFound extends MailPage {
  not_searched?: MailUnsearched[]
}

/** How far each Gmail, Microsoft or IMAP mailbox can be searched on this computer. */
export interface MailIndex {
  enabled: boolean
  mailboxes: {
    mailbox_id: string
    name: string
    done: boolean
    messages: number
    ready: number
    total: number
  }[]
}

export interface MailQuery {
  mailbox?: string
  folder?: string
  role?: MailRole
  q?: string
  unread?: 1
  starred?: 1
  files?: 1
  before?: number
  before_id?: string
  limit?: number
}

export interface MailGuess {
  provider: MailProvider
  imap?: MailServer
  smtp?: MailServer
  /** The page about app passwords, when the provider does not take the normal password. */
  app_password?: string
  /** Where on that page it is, in the words of the provider. */
  password_at?: string
  /** Servers that some mailboxes of the provider are still on, with the normal password. */
  old?: { imap: MailServer; smtp: MailServer }
  /** A mail server of another domain than the address, which the DNS gave. It gets the password. */
  elsewhere?: string
}

/** The registration at Microsoft with which people sign in; an empty id means there is none. */
export interface MicrosoftApp {
  client_id: string
  /** Filled in by the person instead of built in. */
  own: boolean
}

/** A new mailbox, or with `mailbox_id` one that is there and needs a new sign-in. */
export interface MicrosoftAsk {
  email?: string
  name?: string
  sender?: string
  mailbox_id?: string
}

export interface MicrosoftSignIn {
  id: string
  /** The page of Microsoft, for the browser of the person. */
  url: string
  state: 'waiting' | 'done' | 'failed'
  error?: string
  mailbox?: Mailbox
}

export interface OutgoingMail {
  mailbox_id: string
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  text: string
  /** The same with formatting: all of the mail, with its pictures as data: addresses. */
  html?: string
  /** From a web mailbox: with the signature that is in `html`, or without one when it is not there. */
  signed?: boolean
  /** That signature was changed for this mail. */
  sign_edited?: boolean
  /** The message this answers. */
  reply_to_id?: string
  /** For an answer from a web mailbox, where the page fills in the people. */
  reply_all?: boolean
  /** The message whose files go along. */
  forward_id?: string
  /** The draft on the server that this goes on with; it stays in the same conversation. */
  draft_id?: string
  /** `data` is base64. */
  files?: { name: string; type: string; data: string }[]
  /** Reminds you when nobody answers in so many days. */
  remind_days?: number
}

/**
 * A mail that goes out later. unsure: it may have been sent. review: an AI agent prepared it, and it
 * has no time.
 */
export interface PlannedMail {
  id: string
  mailbox_id: string
  state: 'waiting' | 'sending' | 'failed' | 'unsure' | 'review'
  send_at: number
  created_at: number
  error?: string
  mail: OutgoingMail
  files: { name: string; type: string; size: number }[]
  /** Goes up with every change. */
  rev: number
}

export interface PlannedPatch {
  send_at?: number
  mail?: OutgoingMail
  /** The places of the stored files that stay. */
  keep_files?: number[]
  rev?: number
}

/** A sent mail that waits for an answer. */
export interface MailFollowUp {
  id: string
  mailbox_id: string
  subject: string
  people: string[]
  sent_at: number
  due: number
  state: 'waiting' | 'due'
}

export interface MailOverview {
  at: number
  unread: {
    total: number
    mailboxes: { mailbox_id: string; name: string; kind: 'imap' | 'web'; unread: number }[]
    messages: MailMessage[]
    lists: number
  }
  waiting: { due: MailFollowUp[]; open: number }
  planned: PlannedMail[]
  snoozed: { today: MailMessage[]; total: number }
  today: { received: number; sent: number; starred: number }
  trouble: { mailbox_id: string; outbox_id?: string; text: string }[]
}

export interface MailRuleWhen {
  from?: string[]
  to?: string[]
  subject?: string[]
  text?: string[]
  has_files?: boolean
  list?: boolean
}

export interface MailRuleThen {
  move?: 'archive' | 'trash' | ''
  folder_id?: string
  read?: boolean
  star?: boolean
  notify?: 'never' | 'always' | ''
}

export interface MailRule {
  id: string
  /** Empty is every Gmail and IMAP mailbox. */
  mailbox_id?: string
  name: string
  enabled: boolean
  when: MailRuleWhen
  then: MailRuleThen
  /** Leaves out the rules after this one. */
  stop?: boolean
}

export type NewMailRule = Omit<MailRule, 'id'>

export interface MailRuleTrial {
  checked: number
  hits: number
  /** Mail whose text is not on this computer, so nobody knows. */
  unknown: number
  messages: MailMessage[]
}

export interface MailRuleLog {
  n: number
  at: number
  rule_id: string
  rule_name: string
  mailbox_id: string
  mail: { subject: string; from: MailAddress; date: number }
  did: { from?: string; to?: string; read?: boolean; star?: boolean; notify?: 'never' | 'always' }
  error?: string
  undone: boolean
}

export type LeaveWay = 'one_click' | 'mail' | 'web'

export interface MailNewsletter {
  mailbox_id: string
  key: string
  from: MailAddress
  count: number
  unread: number
  read: number
  opened: number
  first: number
  last: number
  /** The newest message, to unsubscribe with. */
  message_id: string
  way?: LeaveWay
  left_at?: number
  /** Mail that came after you left. */
  since?: number
}

/** How leaving a mailing list would go, or how it went. */
export interface MailLeaving {
  message_id: string
  mailbox_id: string
  from: MailAddress
  way: LeaveWay
  /** A host or a mail address. */
  to: string
  url?: string
  done: boolean
  problem?: string
}

export interface MailInsight {
  code?: { text: string }
  trackers: { name: string; host: string; count: number }[]
  warnings: { kind: string; level: 'info' | 'caution'; text: string }[]
  received: number
  sent: number
  list?: MailLeaving
  verified?: boolean
}

export type MailAnswer = 'yes' | 'maybe' | 'no'

export interface MailRepeats {
  /** other: a rule that is too special for a few words. */
  every: 'day' | 'week' | 'month' | 'year' | 'other'
  interval: number
  /** "MO", "TU"; for a month together with `nth`. */
  days?: string[]
  /** Which one in the month; -1 is the last. */
  nth?: number
  month_day?: number
  count?: number
  /** The last day: "2026-12-24". */
  until?: string
  except?: number
}

/** The invitation in a mail. All of it was written by the sender. */
export interface MailInvite {
  message_id: string
  mailbox_id: string
  /** The calendar file in the message. */
  part: string
  kind: 'invitation' | 'change' | 'cancelled' | 'answer' | 'proposal' | 'event'
  title: string
  place?: string
  start?: number
  end?: number
  /** For whole days, in place of the times: "2026-12-24", both included. */
  day?: string
  last_day?: string
  floating?: boolean
  unknown_zone?: string
  repeats?: MailRepeats
  one_of_series?: boolean
  organizer?: MailAddress
  guests?: number
  /** Always https; `host` is what it really opens. */
  link?: string
  host?: string
  /** The answer of somebody else. */
  who?: MailAddress
  said?: MailAnswer
  warning?: string
  can_answer: boolean
  why_not?: string
  /** The address that the answer comes from. */
  from?: string
  /** What you answered. unsure: it may have been sent. older: before the event changed. */
  answer?: { said: MailAnswer; at: number; state: 'sending' | 'sent' | 'unsure'; older?: boolean }
}

export interface MailPart extends MailMessage {
  role?: MailRole
  mine: boolean
}

export type MailFileKind =
  | 'pdf'
  | 'image'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'archive'
  | 'audio'
  | 'video'
  | 'calendar'
  | 'other'

export interface MailFile {
  message_id: string
  mailbox_id: string
  part: string
  name: string
  type: string
  kind: MailFileKind
  size: number
  subject: string
  from: MailAddress
  date: number
}

export interface MailFileQuery {
  q?: string
  kind?: MailFileKind
  from?: string
  mailbox?: string
  /** Only of mail from this time on. */
  after?: number
  before?: number
  before_id?: string
  limit?: number
}

/** Everything about one address, as far as it is on this computer. */
export interface MailPerson {
  name?: string
  email: string
  received: number
  sent: number
  first?: number
  last?: number
  unread: number
  mailboxes: string[]
  files: MailFile[]
  messages: MailMessage[]
}

/** A logo or photo in a signature, as base64. */
export interface MailPicture {
  name: string
  type: string
  /** As it is shown, in pixels. */
  width: number
  data: string
}

export interface MailSignature {
  text: string
  picture?: MailPicture
  /** The text with a line `[image: name]` for the picture. An older core does not send it. */
  full?: string
  /** It goes out with formatting and pictures; `text` says what is in it. */
  formatted?: boolean
  html?: string
  /** This core sends mail with formatting. An older one only sends the text. */
  rich?: boolean
  /** This core takes a signature with formatting from the editor. */
  editable?: boolean
  /** From a web mailbox this core sends the signature as it is in the editor. */
  signs?: boolean
}

export interface MailTemplate {
  id: string
  name: string
  subject: string
  text: string
}

type Query = Record<string, string | number | undefined>

export interface Http {
  get<T>(path: string, query?: Query, signal?: AbortSignal): Promise<T>
  post<T>(path: string, body?: unknown): Promise<T>
  put<T>(path: string, body?: unknown): Promise<T>
  patch<T>(path: string, body: unknown): Promise<T>
  del(path: string): Promise<void>
  /** POST with everything in the address, as the list routes take it. */
  postQuery<T>(path: string, query: Query): Promise<T>
  blob(path: string): Promise<Blob>
  /** The full address with the token that only opens media. */
  mediaUrl(path: string, query?: Query): string
}

const enc = encodeURIComponent

export function mailClient(http: Http) {
  const { get, post, put, patch, del, postQuery } = http
  const box = (id: string, rest = ''): string => `/v1/mail/mailboxes/${enc(id)}${rest}`
  const message = (id: string, rest = ''): string => `/v1/mail/messages/${enc(id)}${rest}`
  const planned = (id: string, rest = ''): string => `/v1/mail/outbox/${enc(id)}${rest}`
  const file = (id: string, part: string): string => message(id, `/files/${enc(part)}`)
  return {
    mailboxes: () => get<Mailbox[]>('/v1/mail/mailboxes'),
    /** Signs in first for an IMAP mailbox, so this can take a while. */
    add: (body: NewMailbox) => post<Mailbox>('/v1/mail/mailboxes', body),
    change: (id: string, body: MailboxPatch) => patch<Mailbox>(box(id), body),
    remove: (id: string) => del(box(id)),
    reconnect: (id: string) => post<Mailbox>(box(id, '/reconnect')),
    /** What the page of a web mailbox shows. */
    setUnread: (id: string, unread: number) => put<Mailbox>(box(id, '/unread'), { unread }),
    /** The start of the inbox as that page shows it. */
    putRecent: (id: string, recent: Omit<MailWebRecent, 'id'>) =>
      put<void>(box(id, '/recent'), recent),
    /** The photos of people that it loaded. */
    putPhotos: (id: string, photos: MailWebPhoto[]) => put<void>(box(id, '/photos'), { photos }),
    forgetRecent: (id: string) => del(box(id, '/recent')),
    folders: (id: string) => get<MailFolder[]>(box(id, '/folders')),
    /** One name, and the folder it comes in; without one it is at the top. */
    addFolder: (id: string, body: { name: string; parent_id?: string }) =>
      post<MailFolder>(box(id, '/folders'), body),
    microsoft: () => get<MicrosoftApp>('/v1/mail/microsoft'),
    setMicrosoft: (client_id: string) => put<MicrosoftApp>('/v1/mail/microsoft', { client_id }),
    startMicrosoft: (ask: MicrosoftAsk) =>
      post<MicrosoftSignIn>('/v1/mail/microsoft/sign-ins', ask),
    microsoftState: (id: string) =>
      get<MicrosoftSignIn>(`/v1/mail/microsoft/sign-ins/${encodeURIComponent(id)}`),
    cancelMicrosoft: (id: string) => del(`/v1/mail/microsoft/sign-ins/${encodeURIComponent(id)}`),
    guess: (email: string) => get<MailGuess>('/v1/mail/guess', { email }),

    /** From this computer; never waits for a server. */
    list: (query: MailQuery, signal?: AbortSignal) =>
      get<MailPage>('/v1/mail/messages', { ...query }, signal),
    /** Gets what is new from the servers; changes arrive as events. */
    refresh: (query: MailQuery & { check?: 1 }) =>
      postQuery<void>('/v1/mail/refresh', { ...query }),
    older: (query: MailQuery) => postQuery<{ added: number }>('/v1/mail/older', { ...query }),
    /** Lets the servers search too, then gives the same as `list`. */
    search: (query: MailQuery) => postQuery<MailFound>('/v1/mail/search', { ...query }),
    index: () => get<MailIndex>('/v1/mail/index'),
    setIndex: (enabled: boolean) => put<MailIndex>('/v1/mail/index', { enabled }),
    get: (id: string) => get<MailBody>(message(id)),
    /** Loads a mail that is not on screen yet, so it does not count as opened. */
    peek: (id: string) => get<MailBody>(message(id), { peek: 1 }),
    /** The cleaned HTML of a mail, for a frame that tells how high it is (hooks/useFrameHeight.ts). */
    frameUrl: (id: string, images: boolean, dark: string) =>
      http.mediaUrl(message(id, '/frame'), {
        fit: 1,
        ...(images && { images: 1 }),
        ...(dark && { dark }),
      }),
    /** Gets the pictures inside a mail from the page of its web mailbox, and gives the mail with them. */
    pictures: (id: string) => post<MailBody>(message(id, '/pictures'), {}),
    /** The same as text, for the browser version. */
    frame: async (id: string, dark: string) =>
      (await http.blob(message(id, `/frame${dark && `?dark=${dark}`}`))).text(),
    fileUrl: (id: string, part: string) => http.mediaUrl(file(id, part)),
    file: (id: string, part: string) => http.blob(file(id, part)),
    mark: (ids: string[], change: { unread?: boolean; starred?: boolean }) =>
      post<void>('/v1/mail/mark', { ids, ...change }),
    move: (ids: string[], to: { role?: MailRole; folder_id?: string }) =>
      post<void>('/v1/mail/move', { ids, ...to }),
    send: (mail: OutgoingMail) => post<void>('/v1/mail/send', mail),
    saveDraft: (mail: OutgoingMail) => post<void>('/v1/mail/drafts', mail),

    overview: () => get<MailOverview>('/v1/mail/overview'),
    outbox: () => get<PlannedMail[]>('/v1/mail/outbox'),
    plan: (mail: OutgoingMail, at: number) =>
      post<PlannedMail>('/v1/mail/outbox', { ...mail, send_at: at }),
    /** The formatted text of a mail for the editor; empty when it only has text. */
    editable: async (id: string) => (await get<{ html: string }>(message(id, '/edit'))).html,
    planned: (id: string) => get<PlannedMail>(planned(id)),
    changePlanned: (id: string, body: PlannedPatch) => patch<PlannedMail>(planned(id), body),
    /** Takes a mail out of the outbox, and keeps it with the drafts when asked. */
    cancelPlanned: (id: string, draft: boolean) => del(planned(id, draft ? '?draft=1' : '')),
    /** With `rev` only when it is still that version. */
    sendPlanned: (id: string, rev?: number) =>
      post<void>(planned(id, rev === undefined ? '/send' : `/send?rev=${rev}`)),

    /** 0 puts it back in the inbox now. */
    snooze: (ids: string[], until: number) => post<void>('/v1/mail/snooze', { ids, until }),
    snoozed: () => get<MailMessage[]>('/v1/mail/snoozed'),

    followUps: () => get<MailFollowUp[]>('/v1/mail/followups'),
    follow: (id: string, days: number) =>
      post<MailFollowUp>('/v1/mail/followups', { message_id: id, days }),
    followLater: (id: string, days: number) =>
      patch<MailFollowUp>(`/v1/mail/followups/${enc(id)}`, { days }),
    unfollow: (id: string) => del(`/v1/mail/followups/${enc(id)}`),

    rules: () => get<MailRule[]>('/v1/mail/rules'),
    saveRule: (rule: MailRule | NewMailRule) =>
      'id' in rule && rule.id
        ? put<MailRule>(`/v1/mail/rules/${enc(rule.id)}`, rule)
        : post<MailRule>('/v1/mail/rules', rule),
    removeRule: (id: string) => del(`/v1/mail/rules/${enc(id)}`),
    orderRules: (ids: string[]) => put<void>('/v1/mail/rules/order', { ids }),
    /** What a rule would hit in the inbox now. Changes nothing. */
    tryRule: (rule: MailRule | NewMailRule) => post<MailRuleTrial>('/v1/mail/rules/try', rule),
    ruleLog: () => get<MailRuleLog[]>('/v1/mail/rules/log'),
    undoRules: (what: { log: number[] } | { rule_id: string }) =>
      post<{ undone: number }>('/v1/mail/rules/undo', what),

    newsletters: () => get<MailNewsletter[]>('/v1/mail/newsletters'),
    /** How leaving would go. Sends nothing. */
    leaving: (id: string) => get<MailLeaving>(message(id, '/unsubscribe')),
    leave: (id: string) => post<MailLeaving>(message(id, '/unsubscribe')),

    /** With peek the page of a web mailbox stays closed: then there is only the code in the first words. */
    insight: (id: string, peek = false) =>
      get<MailInsight>(message(id, peek ? '/insight?peek=1' : '/insight')),
    invite: (id: string) => get<MailInvite>(message(id, '/invite')),
    /** Sends an answer to the organiser. The same answer goes out once, unless `again`. */
    answerInvite: (id: string, answer: MailAnswer, lang: string, again: boolean) =>
      post<MailInvite>(message(id, '/invite'), { answer, lang, again }),
    conversation: (id: string, server = false) =>
      get<MailPart[]>(message(id, '/conversation'), server ? { server: 1 } : undefined),
    person: (email: string) => get<MailPerson>(`/v1/mail/people/${enc(email)}`),
    /** What is known now; the rest follows with mail.logo events. */
    logos: (domains: string[]) => post<MailSenderLogos>('/v1/mail/logos', { domains }),
    /** The photos that are here; others come with mail.photo events. */
    photos: (emails: string[]) =>
      post<{ photos: MailSenderPhoto[] }>('/v1/mail/photos', { emails }).then((r) => r.photos),
    /** Which of these, at most 500, are still there and unread. */
    unread: (ids: readonly string[]) =>
      post<{ ids: string[] }>('/v1/mail/unread', { ids }).then((r) => r.ids),
    files: (query: MailFileQuery) =>
      get<{ files: MailFile[]; more: boolean }>('/v1/mail/files', { ...query }),

    signature: (mailbox: string) => get<MailSignature>(box(mailbox, '/signature')),
    /**
     * Without a picture the one that is there stays; null takes it away. `html` is one with
     * formatting, and goes alone.
     */
    setSignature: (
      mailbox: string,
      change: { text?: string; picture?: MailPicture | null; formatted?: false } | { html: string },
    ) => put<MailSignature>(box(mailbox, '/signature'), change),
    /** Takes over the one in the mail that was sent before, with its formatting. */
    signatureFromSent: (mailbox: string) => post<MailSignature>(box(mailbox, '/signature/sent')),
    /** How a signature with formatting looks, for a frame. */
    signatureUrl: (mailbox: string) => http.mediaUrl(box(mailbox, '/signature/frame')),
    /** The same as text, for the browser version. */
    signatureFrame: async (mailbox: string) =>
      (await http.blob(box(mailbox, '/signature/frame'))).text(),
    templates: () => get<MailTemplate[]>('/v1/mail/templates'),
    saveTemplate: (t: Omit<MailTemplate, 'id'> & { id?: string }) =>
      t.id
        ? put<MailTemplate>(`/v1/mail/templates/${enc(t.id)}`, t)
        : post<MailTemplate>('/v1/mail/templates', t),
    removeTemplate: (id: string) => del(`/v1/mail/templates/${enc(id)}`),
    fillTemplate: (id: string, body: { mailbox_id?: string; to?: MailAddress[]; lang?: string }) =>
      post<{ subject: string; text: string; missing?: string[] }>(
        `/v1/mail/templates/${enc(id)}/fill`,
        body,
      ),

    /** A file that goes along with the mail of a job, as base64: the event only names it. */
    jobFile: (id: string, n: number) =>
      get<{ data: string }>(`/v1/mail/jobs/${enc(id)}/files/${n}`).then((f) => f.data),
    /** Before a mail goes out. It fails when the core has given up on it: then it must not go. */
    takeJob: (id: string) => post<void>(`/v1/mail/jobs/${enc(id)}/take`),
    /** Somebody writes a mail from this web mailbox, so its page can open already. */
    warm: (mailbox: string) => post<void>(box(mailbox, '/warm')),
    finishJob: (id: string, answer: { data: unknown } | { error: string; maybe_sent?: boolean }) =>
      post<void>(`/v1/mail/jobs/${enc(id)}`, answer),
  }
}
