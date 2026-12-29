/** Types of the Atrium core API (see docs/api.md). Times are Unix milliseconds. */
import type { CalendarProvider } from './calendar'
import type {
  MailAnswer,
  MailInvite,
  MailLeaving,
  MailRepeats,
  MailRule,
  NewMailbox,
  OutgoingMail,
} from './mail'

export type NetworkID =
  | 'whatsapp'
  | 'telegram'
  | 'signal'
  | 'instagram'
  | 'messenger'
  | 'linkedin'
  | 'slack'
  | 'teams'
  | 'discord'
  | 'gmessages'
  | 'twitter'
  | 'bluesky'
  | 'snapchat'
  | 't3code'
  | (string & {})

export interface LoginFlowInfo {
  id: string
  name: string
  description: string
}

export interface Network {
  id: NetworkID
  name: string
  letter: string
  color: string
  status: 'available' | 'planned'
  login_flows: LoginFlowInfo[]
  /** Can only be connected on this computer, while the app shows the chats of another Atrium. */
  aside?: boolean
}

export type AccountState =
  | 'connecting'
  | 'connected'
  | 'backfilling'
  | 'transient_disconnect'
  | 'bad_credentials'
  | 'logged_out'
  | 'unknown'

export interface Account {
  id: string
  network: NetworkID
  display_name: string
  handle: string
  avatar_url?: string
  state: AccountState
  state_message?: string
  last_event_at?: number
  /** When the account was added, in milliseconds. */
  created_at?: number
  /** A name the user gave this account; shown next to the network. */
  custom_name?: string
  /** On the computer beside the Atrium whose chats are shown; api/both.ts sets it. */
  aside?: boolean
}

export interface Identity {
  account_id: string
  network: NetworkID
  remote_id: string
  name: string
  handle?: string
  avatar_url?: string
  /** When the user chose the photo of this account for the person. The newest counts. */
  photo_at?: number
}

export interface Contact {
  id: string
  display_name: string
  avatar_url?: string
  identities: Identity[]
}

export interface MergeSuggestion {
  id: string
  contact_ids: [string, string]
  reason: string
}

export interface ChatCapabilities {
  reply: boolean
  /** A direct chat can quote what the person wrote in a group. */
  reply_privately?: boolean
  edit: boolean
  /** How long after sending the network still takes a change, in seconds. Nothing is no limit. */
  edit_seconds?: number
  delete: boolean
  delete_seconds?: number
  /** A message only goes away on the devices of this account. */
  delete_for_me?: boolean
  react: boolean
  /** The only emoji that can be used here; nothing is all of them. */
  reactions?: string[]
  typing: boolean
  read_receipts: boolean
  attachments: boolean
  max_text_length?: number
  voice: boolean
  stickers: boolean
  location: boolean
  /** Contacts go as a contact file; without it as text. */
  contacts?: boolean
  /** The kinds of files that can go so that they open once. */
  view_once?: string[]
  /** Such a file goes without a caption, and is not a reply. */
  view_once_plain?: boolean
  /** A GIF goes as an MP4 that loops. An older core does not say. */
  gif_video?: boolean
  threads: boolean
  polls: boolean
  poll_max_options?: number
  /** The network cannot limit voters to one answer. */
  poll_multiple_only?: boolean
  rename: boolean
  invite: boolean
  remove_members: boolean
  leave: boolean
  block: boolean
  report: boolean
  delete_chat: boolean
  /** Deleting a direct chat can also remove it for the other person. */
  delete_for_both?: boolean
  /** Admins can let people in who asked to join. */
  join_requests?: boolean
  /** A link to a new online meeting can be made here. */
  meeting?: boolean
  /** ||text|| goes as hidden text. */
  spoilers?: boolean
  /** The group photo can be set and removed. */
  set_avatar?: boolean
  /** The description of the group can be changed. */
  set_topic?: boolean
  /** Admins can make others admin, and take that back. */
  set_admins?: boolean
  /** There is a link to join the group with. */
  invite_link?: boolean
  /** A block can only be undone in the network's own app. */
  no_unblock?: boolean
  /** Timers the network accepts, in seconds. */
  disappearing?: number[]
  /** Atrium can call here. An older core does not say. */
  call?: boolean
  video_call?: boolean
}

/** A voice or video call that rings or goes on. */
export interface Call {
  id: string
  account_id: string
  network: NetworkID
  /** Absent when somebody calls with whom there is no chat yet. */
  chat_id?: string
  name: string
  avatar_url?: string
  video: boolean
  outgoing: boolean
  state: 'ringing' | 'connecting' | 'active' | 'ended'
  /** Why it ended. */
  reason?: 'hangup' | 'declined' | 'busy' | 'no_answer' | 'elsewhere' | 'lost' | 'failed'
  /** Through the core, or straight between this window and the other person. */
  media: 'frames' | 'webrtc'
  /** The window or browser that has the sound of it, once there is one. */
  client?: string
  created_at: number
  started_at?: number
  peer_muted: boolean
  peer_video: boolean
  /** Degrees to turn the picture clockwise. */
  peer_rotation?: number
}

export interface MessagePreview {
  sender_name: string
  is_me: boolean
  text: string
  timestamp: number
  /** How far your own message got; absent for messages of others. */
  status?: MessageStatus
  /** An AI agent wrote it as itself. */
  agent?: boolean
}

/** The newest reaction in a chat, when that came after the last message. */
export interface ReactionPreview {
  sender_name: string
  is_me: boolean
  key: string
  /** The start of the message that was reacted to. */
  text: string
  timestamp: number
}

/** 'status' collects the updates of everyone on an account; it is not a conversation. */
export type ChatKind = 'dm' | 'group' | 'channel' | 'status'

/** Groups that belong together, on a network that has those. */
export interface Community {
  id: string
  name: string
  avatar_url?: string
}

export interface Chat {
  id: string
  account_id: string
  network: NetworkID
  kind: ChatKind
  title: string
  /** The description of a group or channel. */
  topic?: string
  avatar_url?: string
  contact_id?: string
  unread_count: number
  mentions: number
  last_message?: MessagePreview
  last_reaction?: ReactionPreview
  last_activity_at: number
  archived: boolean
  pinned: boolean
  /** -1 means muted forever. */
  muted_until?: number | null
  snoozed_until?: number | null
  /** The time of the last message that needs no answer, because the user said so. */
  done_at?: number | null
  capabilities: ChatCapabilities
  low_priority: boolean
  /** The community this group is in, when its name does not say so already. */
  community?: string
  /** That community itself, also for its announcements. */
  in_community?: Community
  /** A name only this user sees; `title` already includes it. */
  custom_title?: string
  mentions_only: boolean
  /** An agent may send with its mark here, from before AgentAccess.as_agent was there for all chats. */
  agents?: boolean
  /** A stranger the user has not accepted yet. */
  request: boolean
  blocked: boolean
  /** The user may not write here (channel, announcement group). */
  read_only?: boolean
  /** How long messages stay, in seconds; 0 is forever. */
  disappearing: number
  labels: string[]
}

/** A set of stickers of a network. */
export interface StickerPack {
  /** The link to the pack, and what it is known by. */
  url: string
  name: string
  /** You added it with its link, so it can be taken away again. */
  added?: boolean
  /** Your favourites on the network and the stickers you sent. */
  own?: boolean
  /** Only there after opening the pack. */
  stickers?: PackedSticker[]
  /** How many more there are that Atrium cannot show. */
  moving?: number
}

/** A sticker in a pack, sent with its media_id. */
export interface PackedSticker {
  id: string
  media_id: string
  url: string
  mime: string
  label?: string
}

export type Availability =
  'auto' | 'available' | 'busy' | 'do_not_disturb' | 'be_right_back' | 'away' | 'offline'

/** The answer that people get by themselves while you are away. */
export interface AwayReply {
  on: boolean
  text: string
  /** For people from other organisations; left out it is the same text. */
  outside?: string
  /** Left out when it stays on until you turn it off. */
  from?: number
  until?: number
}

/** What colleagues see of an account. */
export interface WorkStatus {
  /** Empty when the network does not say. */
  availability: Availability | ''
  note: string
  /** Left out when Atrium may not see it. */
  away?: AwayReply
}

/** What a link to a group or channel leads to. */
export interface Invite {
  name: string
  topic?: string
  /** Left out when the network does not say. */
  members?: number
  channel?: boolean
  /** This account is in it already. */
  joined?: boolean
  /** An admin has to let you in. */
  approval?: boolean
  /** When an invitation in a message ends. */
  until?: number
}

/** A button that a bot put under its message. */
export interface BotButton {
  id: string
  label: string
  /** Buttons of the same row stand next to each other. */
  row: number
  /** `other` is something only the network's own app can do. */
  kind: 'press' | 'link' | 'copy' | 'other'
  style?: string
  url?: string
  text?: string
}

export interface Attachment {
  id: string
  kind: 'image' | 'video' | 'audio' | 'file' | 'sticker'
  mime: string
  name: string
  size?: number
  width?: number
  height?: number
  duration_ms?: number
  voice?: boolean
  /** Loudness per bar, 0 to 1024. */
  waveform?: number[]
  /** What is said in it, once it was turned into text; empty when nobody speaks. */
  transcript?: string
  /** Pages of a document. */
  pages?: number
  /** A video that loops without sound. */
  gif?: boolean
  /** Relative ("/v1/media/<id>"); resolve with the client's `mediaUrl`. */
  url: string
  /**
   * Set when a received file is not here: it comes in soon (queued), waits for a click because it
   * is large (on_demand), could not be fetched (failed), is nowhere anymore (gone), or was refused.
   */
  state?: 'queued' | 'on_demand' | 'failed' | 'gone' | 'too_large' | 'low_disk'
  /** Asks the core for the file. */
  retry_ref?: string
  /** Why it failed: the phone did not answer. */
  why?: 'phone_silent'
  /** A small picture of a story, there before its file is. The core fetches it at the first request. */
  cover_url?: string
}

export interface LinkPreview {
  url: string
  title?: string
  description?: string
  site_name?: string
  image_url?: string
  width?: number
  height?: number
}

/** What a search for an address or place found. `detail` says which one it is. */
export interface FoundAddress extends GeoLocation {
  name: string
  detail?: string
}

export interface GeoLocation {
  lat: number
  lng: number
  name?: string
}

export interface PollOption {
  id: string
  text: string
  votes: number
  me: boolean
  voters: string[]
  /** Who voted for it, first vote first. Absent when nobody did or the network only gives totals. */
  people?: PollVoter[]
}

export interface PollVoter {
  id: string
  name: string
  avatar_url?: string
  me: boolean
  voted_at: number
}

export interface Poll {
  question: string
  options: PollOption[]
  max_choices: number
  total_voters: number
  closed: boolean
}

export interface Edit {
  text: string
  replaced_at: number
}

export interface Receipt {
  chat_id: string
  person_id: string
  name: string
  avatar_url?: string
  read_up_to: number
  /** When they read that message, if the network said so. */
  read_at?: number
}

/** Somebody who began to write and sent nothing. What it was, no network tells. */
export interface Typed {
  id: number
  chat_id: string
  name: string
  /** A voice message that was recorded and not sent. */
  voice?: boolean
  /** The first and the last sign of it. */
  from: number
  to: number
}

export interface TypedSettings {
  /** Remember who began to write and sent nothing. */
  on: boolean
  /** Be online while the person uses their computer, where only that tells who is typing. */
  stay_online: boolean
}

export interface MessageRead {
  person_id: string
  name: string
  avatar_url?: string
  /** Absent when it is known that they read it, but not when. */
  read_at?: number
}

export interface MessageDelivery {
  person_id: string
  name: string
  avatar_url?: string
  delivered_at: number
}

export interface Deliveries {
  /** Whoever is missing did not get it yet. If false, nothing is known about them. */
  complete: boolean
  people: MessageDelivery[]
}

export interface LabelHours {
  /** 0 is Sunday. */
  days: number[]
  from: string
  to: string
}

export interface Label {
  id: string
  name: string
  color: string
  icon: string
  position: number
  hide_from_inbox: boolean
  hours?: LabelHours
  snoozed_until?: number
}

export interface Reminder {
  id: string
  chat_id: string
  message_id?: string
  note?: string
  at: number
  if_no_reply: boolean
  created_at: number
  chat_title?: string
  text?: string
}

export interface Scheduled {
  id: string
  chat_id: string
  text: string
  reply_to?: string
  thread_root?: string
  mentions?: Mention[]
  send_at: number
  cancel_on_reply: boolean
  created_at: number
  error?: string
}

export interface Person {
  id: string
  name: string
  handle?: string
  avatar_url?: string
  contact_id?: string
  chat_id?: string
  admin?: boolean
  is_me?: boolean
}

/** A place with many chats on a network, such as a Discord server. */
export interface Space {
  id: string
  name: string
  /** Its chats come in. */
  on: boolean
}

export interface GroupSpec {
  type: string
  name_needed: boolean
  name_used: boolean
  avatar_used?: boolean
  min_people: number
  max_people?: number
}

export interface Mention {
  person_id: string
  name: string
}

export interface Keeping {
  /** View-once and disappearing messages. */
  vanishing: boolean
}

export interface Storage {
  media_bytes: number
  unused_bytes: number
}

export interface Reaction {
  key: string
  count: number
  me: boolean
  senders: string[]
  /** Who reacted; left out by an optimistic update until the core answers. */
  people?: { id: string; name: string; avatar_url?: string; me: boolean }[]
}

export type MessageStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed'

export interface ContactPhone {
  number: string
  label?: string
  digits?: string
}

export interface ContactCard {
  name: string
  org?: string
  /** Not there on a card with only an email address. */
  phones?: ContactPhone[]
  emails?: string[]
}

export interface Message {
  id: string
  chat_id: string
  account_id: string
  network: NetworkID
  sender: { id: string; name: string; is_me: boolean; avatar_url?: string }
  timestamp: number
  /** Which of two messages with the same timestamp came first. An older core does not send it. */
  order?: number
  kind:
    'text' | 'media' | 'poll' | 'location' | 'contact' | 'call' | 'view_once' | 'notice' | 'system'
  text: string
  html?: string
  attachments: Attachment[]
  /** `chat_id` when the message is in another chat: a private answer to something in a group. */
  reply_to?: {
    id: string
    chat_id?: string
    sender_name: string
    text: string
    /** The first file of that message. */
    attachment?: Attachment
  }
  reactions: Reaction[]
  edited_at?: number
  deleted?: boolean
  /** Of a deleted or view-once message: what it said can still be read. */
  kept?: boolean
  /** Only in the answer with what such a message said: when it was kept. */
  deleted_at?: number
  status: MessageStatus
  error?: string
  client_txn_id?: string
  poll?: Poll
  location?: GeoLocation
  previews?: LinkPreview[]
  forwarded?: { from?: string }
  /** An AI agent wrote it as itself. The line that says so on other apps is not in the text. */
  agent?: boolean
  contacts?: ContactCard[]
  buttons?: BotButton[]
  /** The message is an invitation to this group. */
  invite?: Invite
  /** The line that a call leaves in its chat. Who called is the sender. */
  call?: CallRecord
  thread_root?: string
  thread_count?: number
  bookmarked_at?: number
  chat_title?: string
  /** What a rule or a word says about the notification; only on a message that just came in. */
  alert?: MessageAlert
}

export type LoginStepType = 'user_input' | 'cookies' | 'display_and_wait' | 'webauthn' | 'complete'

export type LoginFieldType =
  | 'username'
  | 'password'
  | 'phone_number'
  | 'email'
  | '2fa_code'
  | 'token'
  | 'url'
  | 'domain'
  | 'select'
  | 'captcha_code'

export interface LoginField {
  id: string
  type: LoginFieldType
  name: string
  description?: string
  placeholder?: string
  default_value?: string
  optional?: boolean
  pattern?: string
  options?: { value: string; label: string }[]
}

export interface CookieSourceSpec {
  type: 'cookie' | 'local_storage' | 'request_header' | 'request_body' | 'redirect_url' | 'special'
  name: string
  cookie_domain?: string
  request_url_regex?: string
}

export interface LoginStep {
  login_id: string
  type: LoginStepType
  step_id: string
  instructions: string
  display?: {
    type: 'qr' | 'emoji' | 'code' | 'nothing'
    data?: string
    image_url?: string
    can_cancel?: boolean
  }
  fields?: LoginField[]
  cookies?: {
    url: string
    user_agent?: string
    wait_for_url_pattern?: string
    extract_js?: string
    fields: { id: string; required: boolean; sources: CookieSourceSpec[] }[]
  }
  webauthn?: { url?: string; public_key: unknown }
  complete?: { account_id: string }
  /** Set when the network rejected the previous answer; the step can be retried. */
  error?: string
  /** A page the user needs for this step. */
  help_url?: string
}

/** Somebody just reacted to a message of yours. */
export interface NewReaction {
  message: Message
  name: string
  key: string
  timestamp: number
}

export interface StreamEvent {
  seq: number
  type: string
  data: unknown
}

/** An account found in another app. `network` is empty when Atrium does not know it. */
export interface ImportedAccount {
  network: NetworkID
  name: string
  label?: string
  phone?: string
  username?: string
}

/** What AI agents may do; each level includes the ones before it. */
export type AgentLevel = 'accounts' | 'read' | 'ask' | 'full'

/** The switch for AI agents, and the program an agent starts. */
export interface AgentAccess {
  enabled: boolean
  /** Empty while it is off. */
  level: AgentLevel | ''
  command: string
  args: string[]
  /** What an agent may do with mail. An older core does not say. */
  mail?: MailLevel
  /** What an agent may do with the calendars of this computer. An older core does not say. */
  calendar?: CalendarLevel
  /** The only mailboxes an agent reaches; null is all of them. An older core does not say. */
  mailboxes?: string[] | null
  /** The same for the calendars. */
  calendars?: string[] | null
  /**
   * Whether agents may send messages with the mark of an agent, in every chat. Null until the person
   * chooses: then only the chats count where it was turned on one by one (Chat.agents).
   */
  as_agent?: boolean | null
  /** How many chats that are, while as_agent is null. */
  as_agent_chats?: number
}

/** What the person can change about it. What is left out stays. */
export type AgentAccessChange = Partial<
  Omit<AgentAccess, 'command' | 'args' | 'level' | 'as_agent' | 'as_agent_chats'>
> & {
  level?: AgentLevel
  as_agent?: boolean
}

/** off: nothing. read: read. ask: also change, and send after a question. full: send by itself. */
export type MailLevel = 'off' | 'read' | 'ask' | 'full'

/** off: nothing. read: look. ask: also change, after a question. full: change by itself. */
export type CalendarLevel = MailLevel

/** Something an AI agent asks for and the person answers. */
export interface AgentRequest {
  id: string
  action:
    | 'add'
    | 'remove'
    | 'move'
    | 'act'
    | 'calendar_add'
    | 'mail_add'
    | 'mail_remove'
    | 'mail_send'
    | `mail_${string}`
  /** Empty for a move, which can have many networks, and for mail. */
  network: NetworkID
  flow_id?: string
  account_id?: string
  /** For a move: the app to read the accounts from, or the accounts the agent named. */
  source?: 'beeper'
  accounts?: { network: NetworkID; label?: string }[]
  /** For calendar_add: the account to connect. */
  calendar?: { provider: CalendarProvider; email?: string }
  /** For an `act`: what will happen when the person says yes. */
  act?: AgentAct
  /** For mail_send: the whole mail, and the mailbox it goes out from. */
  mail?: OutgoingMail
  /** The files that go along with it. */
  mail_files?: { name: string; type: string; size: number }[]
  /** When that goes out; empty is right after the yes. */
  send_at?: number
  /** The planned mail that gets that time, or goes out now. */
  outbox_id?: string
  /** For mail_rule and mail_rule_remove, and how much mail in the inbox it would hit now. */
  rule?: MailRule
  rule_hits?: number
  /** For mail_unsubscribe. */
  unsubscribe?: MailLeaving
  /** For mail_invite: the invitation, and what the agent wants to answer. */
  invite?: MailInvite
  answer?: MailAnswer
  /** For mail_signature: what comes under every mail, and what is there now. */
  signature?: { text: string; was?: string; pictures?: number }
  /** For mail_folder_remove. With `stays` the mail in it is not thrown away. */
  folder?: { folder_id: string; name: string; total: number; stays?: boolean }
  /** For mail_send from a web mailbox: the signature that can still come under it. */
  signed?: string
  mailbox_id?: string
  /** For mail_add. */
  mailboxes?: NewMailbox[]
  status: 'waiting' | 'accepted' | 'done' | 'declined' | 'expired' | 'failed'
  /** Why it did not work after a yes. */
  error?: string
  created_at: number
}

/** Something an AI agent wants to do that other people can notice. */
export interface AgentAct {
  kind: string
  network?: NetworkID
  chat?: string
  /** Its name on the network, when the person sees another one. */
  chat_was?: string
  /** The chat a forwarded message comes from. */
  from?: string
  text?: string
  /** The message that it changes, removes or answers. */
  was?: string
  file?: string
  /** Of the file, in bytes. */
  size?: number
  /** A small version of the photo that is sent, as a data address. */
  picture?: string
  /** Who gets a notification because the text names them. */
  mentions?: string[]
  view_once?: boolean
  name?: string
  people?: string[]
  at?: number
  seconds?: number
  report?: boolean
  /** It goes out with the mark of an agent. */
  as_agent?: boolean
  /** The import of older messages asks the user's phone too. */
  ask_phone?: boolean
  /** An event as it will be, and as it is now. */
  event?: AgentActEvent
  event_was?: AgentActEvent
  /** A rule for chats as it will be; one with an id is there already. */
  rule?: NewChatRule & { id?: string }
  /** Only what changes. */
  work_status?: { availability?: Availability; note?: string; away?: AwayReply }
}

export interface AgentActEvent {
  calendar: string
  title: string
  start?: number
  end?: number
  /** For whole days, as "2026-12-28". */
  day?: string
  last_day?: string
  place?: string
  notes?: string
  link?: string
  repeat?: 'day' | 'week' | 'month' | 'year' | 'never'
  /** Says more than `repeat`: on which days, and until when. */
  rule?: MailRepeats
  guests?: number
}

export interface StyleCount {
  text: string
  count: number
}

/** How the person writes. The shares are percentages of their messages. */
export interface WritingStyle {
  style: {
    messages: number
    languages: StyleCount[]
    words: number
    long: number
    per_turn: number
    capital: number
    period: number
    /** Of the questions; -1 when there are too few. */
    question: number
    exclamation: number
    emoji_share: number
    emoji: StyleCount[]
    often: StyleCount[]
    favorites: StyleCount[]
    /** A short spelling, and in how many percent of the cases the person chooses it. */
    variants: { text: string; instead_of: string; percent: number }[]
    short_share: number
    laugh_share: number
    greets: StyleCount[]
    thanks: StyleCount[]
    closes: StyleCount[]
    examples: { before?: string; sent: string[] }[]
  }
  /** What the person says about it themselves. */
  note: string
}

/** What happens when someone else's AI agent writes in a chat (`agent.trigger`). */
export interface AgentTrigger {
  chat_id: string
  chat: string
  network: NetworkID
  /** The thread of T3 Code that gets the messages, or the project where one is started. */
  thread?: string
  project?: string
  /** The name of that thread or project. */
  target: string
  /** Empty is the careful task of the core. */
  task?: string
  paused?: boolean
  problem?: string
  created_at: number
  last_at?: number
  count?: number
}

export type VoiceLanguage = 'nl' | 'en'

/** An edit or a delete that the network did not take: the others see the message as it was. */
export interface ChangeRefused {
  chat_id: string
  message_id: string
  action: 'edit' | 'delete'
  /** In the words of the network. */
  reason: string
}

/** The settings of hands-free that the core keeps, and how it is doing. */
export interface HandsfreeStatus {
  /** Empty follows the app. */
  lang: VoiceLanguage | ''
  confirm: boolean
  messages: boolean
  ai: boolean
  /** The names of contacts go to the AI service with what is said. */
  names: boolean
  agents: boolean
  project: string
  phone: boolean
  port: number
  address: string
  push: boolean
  push_server: string
  push_topic: string
  push_messages: boolean
  push_text: boolean
  /** Opens the page on a phone. */
  key: string
  listening: boolean
  problem?: string
  t3: boolean
  /** The one of an always-on Atrium: only the language, `confirm`, `messages`, `ai` and `names` exist there. */
  cloud?: boolean
}

/** What the core in the cloud cannot know by itself: it is not where the person is. */
export interface VoicePlace {
  /** The time zone, such as Europe/Amsterdam. */
  zone?: string
  ai_model?: string
  transcribe_model?: string
}

export type HandsfreePatch = Partial<
  Omit<HandsfreeStatus, 'key' | 'listening' | 'problem' | 't3' | 'cloud'>
> & { app_lang?: VoiceLanguage } & VoicePlace

export interface VoiceTurn extends VoicePlace {
  text: string
  client: string
  /** This browser can ask a computer for its AI (`handsfree.ask`). */
  helper?: boolean
  /** The last announcement that was said out loud. */
  heard?: number
  /** Makes "this" the work of an agent. */
  job?: string
  /** What the window can do now. */
  commands?: { id: string; label: string; keywords?: string }[]
  /** The chat or mail that is open, which "this" can be about. */
  chat?: string
  mail?: string
}

export interface VoiceAnswer {
  say: string
  end: boolean
  ask: '' | 'yes' | 'text'
  chat_id?: string
  /** One of the commands, to run now. */
  run?: string
  /** A chat and a mail to show. */
  open?: string
  open_mail?: string
}

/** What hands-free in the cloud asks of the browser that talks, without a key of its own (`handsfree.ask`). */
export interface VoiceAsk {
  id: string
  client: string
  call: 'ai' | 'transcribe'
  data: { instruction?: string; text?: string; media_id?: string }
}

/** Something to say without being asked (`handsfree.say`). */
export interface Announcement {
  id: number
  kind: 'message' | 'agent' | 'reminder' | 'failed'
  say: string
  chat_id?: string
  job_id?: string
  at: number
  /** `text` when this is a question that waits for an answer. */
  ask?: VoiceAnswer['ask']
}

/** Work that was handed to T3 Code by voice (`handsfree.job`). */
export interface VoiceJob {
  id: string
  state: 'starting' | 'running' | 'waiting' | 'done' | 'failed'
  ask: string
  project: string
  chat_id?: string
  chat_title?: string
  /** What can be read out. For waiting work it is the question. */
  short?: string
  /** What T3 Code asks now. With more than one, they can only be answered in T3 Code. */
  questions?: { text: string; options?: { label: string; about?: string }[] }[]
  answer?: string
  error?: string
  created_at: number
  changed_at: number
  heard: boolean
}

/** Something an AI agent asks of this window (`agent.app`). */
export interface AgentAppCall {
  id: string
  type: string
  data?: Record<string, unknown> | null
  /** After this time nobody waits for the answer. */
  until: number
}

export interface Health {
  version: string
  uptime_ms: number
  demo: boolean
  /** The chats and network sign-ins are on a server of the person, not on this computer. */
  always_on?: boolean
  accounts: { total: number; healthy: number }
}

export type ChatFilter = 'inbox' | 'unread' | 'later' | 'archived' | 'all'

export interface ChatPatch {
  archived?: boolean
  pinned?: boolean
  muted_until?: number | null
  snoozed_until?: number | null
  done_at?: number | null
  low_priority?: boolean
  mentions_only?: boolean
  custom_title?: string
}

/** What every kind of outgoing message can carry. */
export interface Outgoing {
  client_txn_id: string
  reply_to?: string
  thread_root?: string
  mentions?: Mention[]
}

export interface SendMessageBody extends Outgoing {
  text?: string
  /** Gives the first link in the text a card. The core fetches its page for that. */
  link_card?: boolean
  /** A file the core already has, such as a sticker someone sent before. */
  media_id?: string
  sticker?: boolean
}

export interface FileOptions {
  voice?: boolean
  sticker?: boolean
  view_once?: boolean
  /** A video that loops without sound. */
  gif?: boolean
  duration_ms?: number
  waveform?: number[]
  width?: number
  height?: number
}

export interface SearchResult {
  chats: Chat[]
  contacts: Contact[]
  messages: (Message & { chat_title: string })[]
}

// --- Account and sync -------------------------------------------------------------

export type SyncState =
  'signed_out' | 'syncing' | 'up_to_date' | 'offline' | 'error' | 'needs_login' | 'needs_key'

/** A network account of the sync account, and the computers it is connected on. */
export interface SyncNetwork {
  key: string
  network: NetworkID
  name: string
  handle?: string
  /** Names of the computers it is connected on. */
  devices: string[]
  here: boolean
  account_id?: string
}

export interface SyncStatus {
  signed_in: boolean
  /** Signed in, but the keyring does not give the key of the sign-in now. */
  locked?: boolean
  server?: string
  /** The account name, or the address for an account of Infaris Auth. */
  user?: string
  method?: SyncMethod['method']
  device_id?: string
  device_name?: string
  state: SyncState
  error?: string
  last_sync?: number
  pending: number
  waiting: number
  unreadable?: number
  server_restored_at?: number
  recovery_confirmed: boolean
  reset_cancelled_at?: number
  /** When a start over that someone asked for takes effect; 0 or absent when none is pending. */
  reset_pending_until?: number
  /** A computer was signed out without replacing the key: the password is needed once. */
  rekey_advised?: boolean
  /** False until the first round after signing in has finished. */
  networks_known?: boolean
  warning?: SyncWarning
  used_bytes?: number
  quota_bytes?: number
  device_settings: boolean
  /** Browsers that are signed in to the account may use this computer. */
  web_access?: boolean
  /** The mailboxes on it too. */
  web_mail?: boolean
  /** A browser asks for that, until this time (Unix ms). */
  web_mail_ask?: number
  web_state?: 'connecting' | 'online' | 'unsupported'
  /** How many browsers are connected right now. */
  web_clients?: number
  /** The other computer or always-on Atrium whose chats are shown, instead of those of this computer. */
  follow?: SyncSource & {
    /** The networks of this computer show beside its chats. */
    here?: boolean
  }
  connect_skipped: boolean
  connect_here: SyncNetwork[]
  networks: SyncNetwork[]
  /** This computer puts the passwords of its mailboxes in the account. An older core has no mail. */
  mail_passwords?: boolean
  /** The account has mail passwords, from this computer or another one. */
  mail_passwords_account?: boolean
  mail_sign_in?: SyncMailSignIn[]
}

/** A mailbox that a person still has to sign in to on this computer. */
export interface SyncMailSignIn {
  id: string
  /** imap: fill in the password. web: open it and sign in there. */
  kind: 'imap' | 'web'
  provider: string
  name: string
  email: string
  /** Where the password goes. */
  server?: string
  username?: string
  /** Another computer changed the server or the username. */
  moved?: boolean
}

/** Atrium in the cloud: an always-on Atrium that the owner of the sync server runs for the account. */
export interface SyncCloud {
  /** This sync server offers it. */
  available: boolean
  /**
   * locked: it does not have the key of what it keeps, so nothing comes in until a device gives it.
   * stopped: signed out, or from before a new key; turning it on goes on with the same chats.
   */
  state: 'off' | 'on' | 'locked' | 'stopped' | 'deleting'
  device_id?: string
  /** The person locked it, so no device unlocks it by itself. */
  paused?: boolean
  /** It takes no new accounts now. */
  full?: boolean
}

/** Moving the accounts of this computer to an always-on Atrium. */
export interface SyncMove {
  /** Empty when nothing is being moved. waiting: sent, but nobody knows whether it arrived. */
  state: '' | 'sending' | 'finishing' | 'waiting'
  networks: string[]
  /** The name of the Atrium that takes them. */
  to?: string
  /** How much of the copy is made, in percent. The total is known once it is done. */
  copied: number
  sent: number
  total: number
  /** How much the other Atrium has put in its place, in percent. Missing or 0: it does not tell. */
  placed?: number
  /** Why the last move did not happen. */
  error?: string
  moved: string[]
  /** How many photos and other files still follow. */
  files: number
}

export interface SyncMoveChoice {
  network: string
  accounts: string[]
  /** Why it cannot be moved: it does not work there, or is connected there already. */
  reason?: 'elsewhere' | 'taken'
}

/** Another Atrium of the account: a computer that is on, or an always-on one. */
/** Which keys an always-on Atrium has. The keys themselves never come back. */
export interface CloudKeys {
  giphy: boolean
  ai: boolean
  /** The address of the AI service that the key is for. */
  ai_url: string
}

export interface SyncSource {
  id: string
  name: string
  always_on?: boolean
}

/** Something about the server the person must know about until they accept it. */
export interface SyncWarning {
  kind: string
  message: string
  at: number
}

export interface SyncDevice {
  id: string
  name: string
  os?: string
  created: number
  last_seen: number
  current: boolean
}

/** One that opens the account in a browser. */
export interface SyncPasskey {
  id: string
  /** The kind of browser that made it. */
  label: string
  created: number
  /** 0 when it never was. */
  used: number
}

/** Whether signing in with a password or a recovery key also takes a code. */
export interface SyncTwoStep {
  /** False when the server is too old for it. */
  available: boolean
  on: boolean
  backup_left: number
}

/** What an authenticator app needs: to type, and as the text of a QR code. */
export interface SyncStepSecret {
  secret: string
  uri: string
}

export interface SyncApproval {
  id: string
  label: string
  /** The new computer showed its code: it can be typed here. The code is only on that screen. */
  ready: boolean
  /** Another computer took this request, so the code has to be typed there. */
  elsewhere?: boolean
}

/** How a sync server signs people in. */
export interface SyncMethod {
  /** infaris: a code by email, through Infaris Auth. */
  method: 'password' | 'infaris'
  server: string
  /** A new account needs an invite code. */
  invite: boolean
  /** Anybody may make an account; otherwise only invited addresses get a code. */
  open: boolean
  /** With infaris: some accounts there still have a name and a password. */
  passwords: boolean
}

export interface SyncCodeSent {
  email: string
  code_length: number
  expires_in: number
}

export interface SyncPairStatus {
  /** confirm: an answer came in, and only the person knows if it is from their other computer. */
  state: 'waiting' | 'compare' | 'confirm' | 'denied'
  code?: string
}

/** What the person typed to sign in or make an account. */
export interface SyncCredentials {
  server: string
  user: string
  password: string
  invite?: string
  device_name?: string
  /** For an account with two-step verification. */
  code?: string
}

/** How far the import of all older messages of a network is, see docs/api.md. */
export interface HistoryImport {
  network: NetworkID
  /** Where those are: on your phone (WhatsApp), all on this computer (Signal), or at the network. */
  source: 'phone' | 'here' | 'network'
  /** phone: who is asked does not answer. full: the disk is. */
  state: 'idle' | 'running' | 'phone' | 'offline' | 'full' | 'done'
  chats: number
  done: number
  messages: number
  /** On this computer, and can still be added to a chat. */
  waiting: number
  /** The running import asks the phone too. */
  ask_phone?: boolean
  chat?: string
}

/** What is on the outside is WhatsApp. An older core has nothing else, and does not name it. */
export type HistoryAnswer = Omit<HistoryImport, 'network' | 'source'> & {
  networks?: HistoryImport[]
}

export interface NameCount {
  name: string
  count: number
}

export interface DayCount {
  /** 2026-12-22 */
  day: string
  count: number
}

/** What happened in one conversation, or in all of them together. */
export interface Stats {
  total: number
  mine: number
  words: number
  my_words: number
  first_at: number
  last_at: number
  months: { month: string; total: number; mine: number }[]
  hours: number[]
  weekdays: number[]
  photos: number
  videos: number
  voice: number
  voice_ms: number
  emojis: NameCount[]
  my_emojis: NameCount[]
  busiest: DayCount
  streak: DayCount
  my_reply: number
  their_reply: number
  starts: number
  my_starts: number
  people?: NameCount[]
  /** How often others began to write and sent nothing, as far as Atrium remembers. */
  typed?: number
  /** How often the other person was in a direct chat, at the least. */
  visits?: number
  /** Those of the last seven days, and when they were there last. Only for one conversation. */
  visits_week?: number
  last_visit?: number
}

export interface TalkStats extends Stats {
  key: string
  chat_ids: string[]
  title: string
  avatar_url?: string
  group: boolean
}

export interface YearStats {
  year: number
  years: number[]
  all: Stats
  people: TalkStats[]
  groups: TalkStats[]
  people_count: number
  group_count: number
}

/** A person or group in the story of a year. */
export interface TalkRef {
  key: string
  title: string
  avatar_url?: string
  group: boolean
}

export interface TalkCount {
  talk: TalkRef
  count: number
}

/** Who you wrote with much more, or less, in the second half of the year. */
export interface Shift {
  talk: TalkRef
  early: number
  late: number
  months: Stats['months']
}

/** What you do, beside what the people you write with do. */
export interface Habit {
  name:
    | 'night'
    | 'early'
    | 'weekend'
    | 'words'
    | 'emoji'
    | 'voice'
    | 'laugh'
    | 'ask'
    | 'react'
    | 'starts'
    | 'ends'
    | 'reply'
  mine: number
  others: number
}

/** What stands out in a year, for Wrapped. What there is too little of is not there. */
export interface YearStory {
  year: number
  days: DayCount[]
  /** When you write: seven days from Monday, of 24 hours. */
  week: number[][]
  networks: { network: NetworkID; total: number; months: Stats['months'] }[]
  /** The person with the most messages in each month. */
  tops: { month: string; talk: TalkRef; count: number }[]
  /** The year before, up to the same day. */
  before?: { total: number; mine: number }
  first?: { talk: TalkRef; at: number; mine: boolean }
  long_talk?: { talk: TalkRef; from: number; to: number; count: number; mine: number }
  night?: TalkCount
  back?: { talk: TalkRef; quiet_days: number; day: string; count: number }
  silence?: { from: number; to: number }
  new_people: TalkCount[]
  new_count: number
  groups: { total: number; mine: number; quiet?: { talk: TalkRef; total: number; mine: number } }
  reactions: {
    given: number
    got: number
    mine: NameCount[]
    fan?: TalkCount
    best?: { talk: TalkRef; text: string; count: number; at: number }
  }
  laughs: { mine: number; theirs: number; who?: TalkCount }
  words: { word: string; count: number; times: number }[]
  /** A word that somebody else wrote again and again before you ever did. */
  borrowed?: { word: string; talk: TalkRef; before: number; day: string; count: number }
  /** How few people make up half of your messages. */
  half: number
  mornings?: TalkCount
  evenings?: TalkCount
  written_days: number
  ritual?: { talk: TalkRef; weekday: number; hour: number; count: number; weeks: boolean[] }
  long?: { talk: TalkRef; words: number }
  short?: { talk: TalkRef; words: number }
  closer?: Shift
  further?: Shift
  habits: Habit[]
}

export interface MessageAlert {
  notify: 'always' | 'never'
  /** The word it was about, when a word made it. */
  word?: string
}

export interface ChatRuleWhen {
  /** In the name of who wrote it; one of the words is enough. */
  from?: string[]
  chat?: string[]
  text?: string[]
  networks?: NetworkID[]
  kinds?: ('dm' | 'group' | 'channel')[]
  has_files?: boolean
}

export interface ChatRuleThen {
  /** The id of a label. */
  label?: string
  archive?: boolean
  mute?: boolean
  low_priority?: boolean
  read?: boolean
  notify?: 'always' | 'never' | ''
}

/** Does something with a chat when a new message comes in. */
export interface ChatRule {
  id: string
  name: string
  enabled: boolean
  when: ChatRuleWhen
  then: ChatRuleThen
  /** Leaves out the rules after this one. */
  stop?: boolean
}

export type NewChatRule = Omit<ChatRule, 'id'>

export interface ChatRuleLog {
  n: number
  at: number
  rule_id: string
  rule_name: string
  chat_id: string
  chat_title: string
  did: ChatRuleThen
  undone: boolean
}

export interface ChatRuleTrial {
  checked: number
  hits: number
  chats: number
  messages: Message[]
}

export type SharedKind = 'media' | 'files' | 'links'

export interface CallRecord {
  video?: boolean
  group?: boolean
  /** Not there when the network does not say how it went. */
  result?: 'answered' | 'missed' | 'declined' | 'busy' | 'elsewhere' | 'failed'
  /** How long the two talked. */
  seconds?: number
}

export interface CallQuery {
  /** Only calls of others that got no answer. */
  missed?: boolean
  q?: string
  cursor?: string
  limit?: number
}

export interface SharedQuery {
  kind: SharedKind
  q?: string
  network?: NetworkID
  /** Only these chats, comma separated. */
  chat_ids?: string
  cursor?: string
  limit?: number
}

// ---- coding agents of T3 Code ----------------------------------------------------------------

export interface CoderModel {
  provider: string
  model: string
  options?: { id: string; value: string | boolean }[]
}

export type CoderAccess = 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access'

export interface CoderOption {
  value: string
  label: string
  description?: string
}

export interface CoderQuestion {
  id: string
  header?: string
  question: string
  options: CoderOption[]
  multiple?: boolean
  /** Another answer than the options can be typed. */
  own: boolean
  optional?: boolean
}

/** What a coding agent waits for. `elsewhere` can only be done in T3 Code itself. */
export interface CoderRequest {
  id: string
  kind: 'questions' | 'approval' | 'elsewhere'
  prompt?: string
  reason?: string
  decisions?: { id: string; label: string; warning?: string }[]
  questions?: CoderQuestion[]
}

/** How the coding agent of a chat is doing. */
export interface Coder {
  thread_id: string
  environment_id: string
  project?: string
  branch?: string
  status: 'idle' | 'queued' | 'working' | 'waiting' | 'done' | 'stopped' | 'failed'
  error?: string
  /** False when you may only read here. */
  control: boolean
  settled: boolean
  request?: CoderRequest
  /** A plan that waits for a yes, in Markdown. */
  plan?: string
  queued: { id: string; text: string }[]
  held?: boolean
  model: CoderModel
  access: CoderAccess
  planning: boolean
  /** What a message does while the agent works. */
  delivery: 'steer' | 'queue'
}

export type CoderAnswers = Record<string, string | string[]>

export type CoderAction =
  | { do: 'stop' | 'settle' | 'unsettle' | 'build' | 'resume-queue' }
  | { do: 'decide'; id: string; decision: string }
  | { do: 'answer'; id: string; answers: CoderAnswers }
  | { do: 'dismiss' | 'send-queued' | 'drop-queued'; id: string }
  | { do: 'model'; model: CoderModel }
  | { do: 'access'; access: CoderAccess }
  | { do: 'planning'; planning: boolean }
  | { do: 'delivery'; delivery: Coder['delivery'] }

export interface CoderModelEntry {
  id: string
  name: string
  default?: boolean
  /** Without choices it is on or off. */
  options?: { id: string; name: string; choices?: CoderOption[]; value?: string | boolean }[]
}

/** What a new coding agent can be started with. */
export interface CoderChoices {
  /** The computer it works on. */
  name: string
  control: boolean
  projects: { id: string; name: string; model?: CoderModel; worktree?: boolean }[]
  providers: { id: string; name: string; models: CoderModelEntry[] }[]
  model?: CoderModel
  access: CoderAccess
  worktree: boolean
}

export interface CoderStart {
  project: string
  text: string
  model: CoderModel
  access: CoderAccess
  planning: boolean
  worktree: boolean
  client_txn_id: string
}
