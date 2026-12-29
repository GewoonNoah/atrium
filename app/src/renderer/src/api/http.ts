import type { MailAsk } from '@/lib/home'
import type { AiChatParams, CoreConnection, Gif } from '@shared/ipc'
import { td } from '@/lib/i18n'
import { ApiError, type StreamHandle, type StreamHandlers } from './client'
import { calendarClient } from './calendar'
import { mailClient } from './mail'
import { openReconnectingStream, type StreamSocket } from './stream'
import type {
  Account,
  Availability,
  StickerPack,
  AwayReply,
  WorkStatus,
  AgentAccess,
  AgentAccessChange,
  AgentRequest,
  AgentTrigger,
  Call,
  CallQuery,
  Chat,
  Coder,
  CoderAction,
  CoderChoices,
  CoderStart,
  ChatFilter,
  ChatPatch,
  ChatRule,
  ChatRuleLog,
  ChatRuleTrial,
  Contact,
  ContactCard,
  Deliveries,
  Edit,
  FileOptions,
  FoundAddress,
  GroupSpec,
  Health,
  HandsfreePatch,
  HandsfreeStatus,
  HistoryAnswer,
  Keeping,
  ImportedAccount,
  Invite,
  Label,
  LoginStep,
  MergeSuggestion,
  Message,
  MessageRead,
  Network,
  NetworkID,
  NewChatRule,
  Outgoing,
  Person,
  Receipt,
  Reminder,
  Scheduled,
  SearchResult,
  SendMessageBody,
  SharedQuery,
  Space,
  Stats,
  Storage,
  Typed,
  TypedSettings,
  VoiceAnswer,
  VoiceJob,
  VoiceTurn,
  SyncApproval,
  SyncCloud,
  SyncCodeSent,
  SyncCredentials,
  CloudKeys,
  SyncDevice,
  SyncMethod,
  SyncPairStatus,
  SyncPasskey,
  SyncMove,
  SyncMoveChoice,
  SyncSource,
  SyncStatus,
  SyncStepSecret,
  SyncTwoStep,
  YearStats,
  YearStory,
  WritingStyle,
} from './types'

type Query = Record<string, string | number | undefined>

interface RequestOptions {
  query?: Query
  body?: unknown
  form?: FormData
  /** The raw bytes of a file as the whole body. */
  bytes?: Blob
  signal?: AbortSignal
}

function withQuery(path: string, query?: Query): string {
  if (!query) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

/** How much larger than its place a photo is asked for. */
const SHARPER = 1.4

/** Everything the UI needs from the core. */
export type AtriumClient = ReturnType<typeof createHttpClient>

/** Another way to the core than HTTP on this computer (src/web/tunnel.ts). */
export interface Transport {
  fetch: (
    path: string,
    init: {
      method: string
      headers: Record<string, string>
      body?: BodyInit
      signal?: AbortSignal
    },
  ) => Promise<Response>
  listen: (since: number | undefined) => Promise<StreamSocket | string>
  /** Instead of listen, when there is more than one to listen to. */
  stream?: (handlers: StreamHandlers) => StreamHandle
}

/** HTTP to the core. With `here` it is about this computer, also when that follows another Atrium. */
export function directTransport({ baseUrl, token }: CoreConnection, here = false): Transport {
  const at = (path: string): string =>
    baseUrl + (here ? `${path}${path.includes('?') ? '&' : '?'}here=1` : path)
  const send: Transport['fetch'] = (path, { method, headers, body, signal }) =>
    fetch(at(path), {
      method,
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body,
      // Lets a message that was held back still leave while the window closes.
      keepalive: typeof body === 'string' && body.length < 60_000,
      signal,
    }).catch((error: unknown) => {
      // The browser only says "Failed to fetch". It stays a TypeError: nobody knows whether the
      // core did it before it went away, and some callers have to know that.
      if (!(error instanceof TypeError)) throw error
      throw new TypeError(td('Atrium is starting again. Try once more in a moment.'), {
        cause: error,
      })
    })
  return {
    fetch: send,
    // The API token never goes into a URL: each connection gets a ticket that works once.
    listen: async (since) => {
      const answer = await send('/v1/stream/ticket', { method: 'POST', headers: {} })
      if (!answer.ok) throw new Error(`No ticket (${answer.status})`)
      const { ticket } = (await answer.json()) as { ticket: string }
      const path = `/v1/stream?ticket=${encodeURIComponent(ticket)}${since ? `&since=${since}` : ''}`
      return at(path).replace(/^http/, 'ws')
    },
  }
}

/** Typed client for the core's HTTP + WebSocket API. */
export function createHttpClient(
  connection: CoreConnection,
  transport: Transport = directTransport(connection),
) {
  const { baseUrl, token, mediaToken } = connection

  async function raw(method: string, path: string, options: RequestOptions = {}) {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
    let body: BodyInit | undefined = options.form ?? options.bytes
    if (!body && options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    const target = withQuery(path, options.query)
    const response = await transport.fetch(target, {
      method,
      headers,
      body,
      signal: options.signal,
    })
    if (response.ok) return response
    let code = 'http_error'
    let message = `${method} ${path} failed (${response.status})`
    try {
      const payload = (await response.json()) as { error?: { code?: string; message?: string } }
      code = payload.error?.code ?? code
      message = payload.error?.message ?? message
    } catch {
      // Body was not JSON; keep the generic message.
    }
    throw new ApiError(response.status, code, message)
  }

  async function request<T>(method: string, path: string, options?: RequestOptions): Promise<T> {
    const response = await raw(method, path, options)
    return (response.status === 204 ? undefined : await response.json()) as T
  }

  const get = <T>(path: string, query?: Query, signal?: AbortSignal) =>
    request<T>('GET', path, { query, signal })
  const post = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
    request<T>('POST', path, { body, signal })
  const put = <T>(path: string, body?: unknown) => request<T>('PUT', path, { body })
  const patch = <T>(path: string, body: unknown) => request<T>('PATCH', path, { body })
  const del = <T = void>(path: string) => request<T>('DELETE', path)

  const enc = encodeURIComponent
  const chat = (id: string, rest = ''): string => `/v1/chats/${enc(id)}${rest}`
  const message = (id: string, rest = ''): string => `/v1/messages/${enc(id)}${rest}`
  const account = (id: string, rest = ''): string => `/v1/accounts/${enc(id)}${rest}`
  const call = (id: string, rest = ''): string => `/v1/calls/${enc(id)}${rest}`
  const login = (id: string, rest = ''): string => `/v1/logins/${enc(id)}${rest}`

  const mediaPath = (path: string, query?: Query): string =>
    `${baseUrl}${withQuery(path, { token: mediaToken ?? token, ...query })}`

  return {
    calendar: calendarClient({ get, post, put, patch, del }),
    mail: mailClient({
      get,
      post,
      put,
      patch,
      del,
      postQuery: (path, query) => request('POST', path, { query }),
      blob: async (path) => (await raw('GET', path)).blob(),
      mediaUrl: mediaPath,
    }),

    health: () => get<Health>('/v1/health'),
    /** Only for the browser version: lets the window of the desktop app do something. */
    webWindow: <T>(call: string, data: Record<string, unknown> = {}) =>
      post<T>(`/v1/web/window/${enc(call)}`, data),
    /** Only for the browser version: asks on the computer whether mail may be here. */
    webAskMail: () => post<{ mail_ask: MailAsk }>('/v1/web/mail/ask'),
    /** The keys that an always-on Atrium keeps for all devices, and what it does with them. */
    keys: () => get<CloudKeys>('/v1/keys'),
    setKey: (name: string, change: { value?: string; url?: string }) =>
      put<CloudKeys>(`/v1/keys/${enc(name)}`, change),
    /** An older Atrium ignores `previews` and gives them right away. */
    gifs: (q: string) => get<Gif[]>('/v1/gifs', { q, previews: 'later' }),
    gifPreview: (from: string) => get<{ preview: string }>('/v1/gif-preview', { from }),
    gif: (id: string, video: boolean) =>
      get<{ data: string }>(`/v1/gifs/${enc(id)}`, { video: video ? 'true' : undefined }),
    aiChat: (model: string, messages: AiChatParams['messages']) =>
      post<{ text: string }>('/v1/ai/chat', { model, messages }),
    aiTranscribe: (model: string, media_id: string) =>
      post<{ text: string }>('/v1/ai/transcribe', { model, media_id }),
    aiHear: (body: { model: string; language: string; audio: string; names?: string[] }) =>
      post<{ text: string }>('/v1/ai/hear', body),
    networks: () => get<Network[]>('/v1/networks'),
    storage: () => get<Storage>('/v1/storage'),
    /** What is kept besides deleted messages. */
    keeping: () => get<Keeping>('/v1/keep'),
    setKeeping: (body: Keeping) => put<Keeping>('/v1/keep', body),
    typedSettings: () => get<TypedSettings>('/v1/typed'),
    setTypedSettings: (body: TypedSettings) => put<TypedSettings>('/v1/typed', body),
    /** Says that somebody uses this computer. Only counts for who chose to stay online for that. */
    here: (here: boolean, screen: string) => post<void>('/v1/here', { here, screen }),
    cleanStorage: () => post<{ freed_bytes: number }>('/v1/storage/clean'),

    accounts: () => get<Account[]>('/v1/accounts'),
    reconnectAccount: (id: string) => post<Account>(account(id, '/reconnect')),
    removeAccount: (id: string) => del(account(id)),
    renameAccount: (id: string, customName: string) =>
      patch<Account>(account(id), { custom_name: customName }),
    accountPeople: (id: string) => get<Person[]>(account(id, '/people')),
    findPerson: (id: string, identifier: string) =>
      post<Person>(account(id, '/people/find'), { identifier }),
    /** People beyond the address book, by name. Empty where the network cannot search. */
    searchPeople: (id: string, q: string) => get<Person[]>(account(id, '/people/search'), { q }),
    spaces: (id: string) => get<Space[]>(account(id, '/spaces')),
    setSpace: (id: string, spaceId: string, on: boolean) =>
      put<Space[]>(account(id, `/spaces/${enc(spaceId)}`), { on }),
    startChat: (id: string, personId: string) =>
      post<Chat>(account(id, '/chats'), { person_id: personId }),
    groupSpecs: (id: string) => get<GroupSpec[]>(account(id, '/groups')),
    createGroup: (id: string, body: { type: string; name: string; people: string[] }) =>
      post<Chat>(account(id, '/groups'), body),
    /** What an invite link leads to. Nobody notices. */
    lookAtInvite: (id: string, link: string) => post<Invite>(account(id, '/invites'), { link }),
    makeMeeting: (id: string, subject: string) =>
      post<{ link: string }>(account(id, '/meetings'), { subject }),
    joinGroup: (id: string, link: string) => post<void>(account(id, '/join'), { link }),

    stickerPacks: (id: string) => get<StickerPack[]>(account(id, '/sticker-packs')),
    /** Gets the stickers of a pack; with `add` it stays in the list. */
    openStickerPack: (id: string, url: string, add = false) =>
      post<StickerPack>(account(id, '/sticker-packs'), { url, add }),
    forgetStickerPack: (id: string, url: string) =>
      del(account(id, `/sticker-packs?url=${enc(url)}`)),
    /** What colleagues see of an account at work. */
    workStatus: (id: string) => get<WorkStatus>(account(id, '/status')),
    setWorkStatus: (
      id: string,
      body: { availability?: Availability; note?: string; away?: AwayReply },
    ) => put<void>(account(id, '/status'), body),

    coder: (chatId: string) => get<Coder>(chat(chatId, '/coder')),
    actCoder: (chatId: string, action: CoderAction) => post<Coder>(chat(chatId, '/coder'), action),
    coderChoices: (id: string) => get<CoderChoices>(account(id, '/coder')),
    startCoder: (id: string, body: CoderStart) => post<Chat>(account(id, '/coder'), body),
    /** T3 Code on this computer, wherever the chats come from. Not for a browser. */
    t3Here: () => get<{ here: boolean; away: boolean }>('/v1/t3code'),
    /** A code to connect it with. It works once. */
    pairT3: (read: boolean, away: boolean) =>
      post<{ address: string; code: string }>('/v1/t3code/pair', { read, away }),

    /** `aside` is only for api/both.ts: on this computer, and not where most chats are. */
    startLogin: (network: string, flowId: string, accountId?: string, aside?: boolean) =>
      post<LoginStep>('/v1/logins', {
        network,
        flow_id: flowId,
        account_id: accountId,
        aside: aside || undefined,
      }),
    submitLogin: (
      id: string,
      body: {
        step_id: string
        fields?: Record<string, string>
        cookies?: Record<string, string>
      },
    ) => post<LoginStep>(login(id, '/submit'), body),
    waitLogin: (id: string, stepId: string, signal?: AbortSignal) =>
      post<LoginStep>(login(id, '/wait'), { step_id: stepId }, signal),
    cancelLogin: (id: string) => del(login(id)),

    startBeeperImport: () => post<{ id: string; url: string }>('/v1/import/beeper'),
    waitBeeperImport: (id: string, signal?: AbortSignal) =>
      post<{ ready: boolean; accounts: ImportedAccount[] | null }>(
        `/v1/import/beeper/${enc(id)}/wait`,
        undefined,
        signal,
      ),
    cancelBeeperImport: (id: string) => del(`/v1/import/beeper/${enc(id)}`),

    handsfree: () => get<HandsfreeStatus>('/v1/handsfree'),
    setHandsfree: (body: HandsfreePatch) => patch<HandsfreeStatus>('/v1/handsfree', body),
    newHandsfreeKey: () => post<HandsfreeStatus>('/v1/handsfree/key'),
    voiceTurn: (body: VoiceTurn, signal?: AbortSignal) =>
      post<VoiceAnswer>('/v1/handsfree/turn', body, signal),
    answerVoice: (id: string, body: { result?: { text: string }; error?: string }) =>
      post<void>(`/v1/handsfree/answers/${enc(id)}`, body),
    voiceNames: () => get<{ names: string[]; share: boolean }>('/v1/handsfree/names'),
    voiceProjects: () =>
      get<{ projects: { id: string; title: string }[] }>('/v1/handsfree/projects'),
    voiceJobs: () => get<{ jobs: VoiceJob[] }>('/v1/handsfree/jobs'),
    removeVoiceJob: (id: string) => del(`/v1/handsfree/jobs/${enc(id)}`),
    checkHandsfreeAddress: () => post<void>('/v1/handsfree/check'),
    testHandsfreePush: () => post<void>('/v1/handsfree/push'),

    writingStyle: (chatId?: string) => get<WritingStyle>('/v1/style', { chat_id: chatId }),
    saveWritingStyle: (note: string, chatId = '') =>
      put<unknown>('/v1/style', { chat_id: chatId, note }),

    agentTriggers: () => get<{ triggers: AgentTrigger[] }>('/v1/triggers'),
    saveAgentTrigger: (
      chatId: string,
      body: { thread?: string; project?: string; task?: string },
    ) => put<AgentTrigger>(`/v1/chats/${enc(chatId)}/trigger`, body),
    removeAgentTrigger: (chatId: string) => del(`/v1/chats/${enc(chatId)}/trigger`),

    agentAccess: () => get<AgentAccess>('/v1/agent-access'),
    setAgentAccess: (change: AgentAccessChange) => put<AgentAccess>('/v1/agent-access', change),
    agentRequests: () => get<AgentRequest[]>('/v1/agent-requests'),
    answerAgent: (
      id: string,
      body: { status: 'accepted' | 'done' | 'declined'; account_id?: string },
    ) => post<AgentRequest>(`/v1/agent-requests/${enc(id)}`, body),
    /** Tells how something went that an agent asked of this window. */
    answerAgentApp: (id: string, body: { result?: unknown; error?: string }) =>
      post<void>(`/v1/agent-app/${enc(id)}`, body),
    /** The file that belongs to it. */
    agentAppFile: async (id: string) => (await raw('GET', `/v1/agent-app/${enc(id)}/file`)).blob(),

    chats: (query: { filter: ChatFilter; cursor?: string; limit?: number }) =>
      get<{ chats: Chat[]; next_cursor?: string }>('/v1/chats', { ...query }),
    chat: (id: string) => get<Chat>(chat(id)),
    /** `mirror` repeats a pin or mute on the network itself. */
    patchChat: (id: string, body: ChatPatch, mirror = false) =>
      patch<Chat>(chat(id), mirror ? { ...body, mirror } : body),
    /** One patch for up to 5,000 chats in one request; the answer says which ones worked. */
    patchChats: (ids: string[], body: ChatPatch, mirror = false) =>
      patch<{ results: { id: string; ok: boolean; error?: string }[] }>('/v1/chats', {
        ids,
        patch: mirror ? { ...body, mirror } : body,
      }),
    /** `receipt: false` reads without telling the other side. */
    markRead: (id: string, receipt: boolean) => post<Chat>(chat(id, '/read'), { receipt }),
    markUnread: (id: string, mirror = false) => post<Chat>(chat(id, '/unread'), { mirror }),
    /** Asks the network for messages from before the oldest one here. Can take a while. */
    loadHistory: (id: string) => post<{ added: number; more: boolean }>(chat(id, '/history')),
    /** Gets a chat ready for a first message, so that it leaves at once. Nobody notices. */
    prepare: (id: string) => post<void>(chat(id, '/prepare')),
    setTyping: (id: string, typing: boolean) => post<void>(chat(id, '/typing'), { typing }),
    /** Says which chat is open. Some networks only then tell who is typing. */
    setViewing: (id: string, viewing: boolean) => post<void>(chat(id, '/viewing'), { viewing }),
    members: (id: string) => get<Person[]>(chat(id, '/members')),
    addMember: (id: string, personId: string) =>
      post<Chat>(chat(id, '/members'), { person_id: personId }),
    removeMember: (id: string, personId: string) =>
      del<Chat>(chat(id, `/members/${enc(personId)}`)),
    setAdmin: (id: string, personId: string, admin: boolean) =>
      put<Chat>(chat(id, `/members/${enc(personId)}/admin`), { admin }),
    /** With `reset` the network makes a new link, and the old one stops working. */
    inviteLink: (id: string, reset = false) =>
      post<{ link: string }>(chat(id, '/invite-link'), { reset }),
    setTopic: (id: string, topic: string) => put<Chat>(chat(id, '/topic'), { topic }),
    renameGroup: (id: string, name: string) => post<Chat>(chat(id, '/rename'), { name }),
    setChatAvatar: (id: string, image: Blob) =>
      request<Chat>('PUT', chat(id, '/avatar'), { bytes: image }),
    removeChatAvatar: (id: string) => del<Chat>(chat(id, '/avatar')),
    leaveChat: (id: string) => post<void>(chat(id, '/leave')),
    /** With `both` it also goes away for the other person. */
    deleteChat: (id: string, both = false) => del(`${chat(id)}${both ? '?both=true' : ''}`),
    /** Takes a chat away in Atrium only; the network keeps it. */
    removeChatHere: (id: string) => post<void>(chat(id, '/remove')),
    joinRequests: (id: string) => get<Person[]>(chat(id, '/join-requests')),
    answerJoinRequest: (id: string, personId: string, accept: boolean) =>
      put<Chat>(chat(id, `/join-requests/${enc(personId)}`), { accept }),
    acceptRequest: (id: string) => post<Chat>(chat(id, '/accept')),
    block: (id: string, block: boolean, report = false) =>
      post<Chat>(chat(id, '/block'), { block, report }),
    setDisappearing: (id: string, seconds: number) =>
      post<Chat>(chat(id, '/disappearing'), { seconds }),
    receipts: (id: string) => get<Receipt[]>(chat(id, '/receipts')),
    typed: (id: string) => get<Typed[]>(chat(id, '/typed')),
    setChatLabels: (id: string, labels: string[]) => put<Chat>(chat(id, '/labels'), { labels }),
    exportChat: async (id: string, format: 'txt' | 'json') =>
      (await raw('GET', chat(id, '/export'), { query: { format } })).blob(),

    messages: (query: {
      chatIds: string[]
      before?: number
      after?: number
      around?: number
      limit?: number
    }) =>
      get<{ messages: Message[]; has_more: boolean; has_newer?: boolean }>('/v1/messages', {
        chat_ids: query.chatIds.join(','),
        before: query.before,
        after: query.after,
        around: query.around,
        limit: query.limit ?? 50,
      }),
    message: (id: string) => get<Message>(message(id)),
    thread: (id: string) => get<Message[]>(message(id, '/thread')),
    edits: (id: string) => get<Edit[]>(message(id, '/edits')),
    /** What a deleted or view-once message said. */
    deletedMessage: (id: string) => get<Message>(message(id, '/deleted')),
    /** Removes what is kept of such a message. */
    forgetDeleted: (id: string) => del(message(id, '/deleted')),
    reads: (id: string) => get<MessageRead[]>(message(id, '/reads')),
    deliveries: (id: string) => get<Deliveries>(message(id, '/deliveries')),
    sendMessage: (chatId: string, body: SendMessageBody) =>
      post<Message>(chat(chatId, '/messages'), body),
    sendFile: (
      chatId: string,
      file: File,
      caption: string,
      out: Outgoing,
      options: FileOptions = {},
    ) => {
      const form = new FormData()
      const fields: Record<string, unknown> = { caption, ...out, ...options }
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined || value === false) continue
        form.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
      }
      form.set('file', file)
      return request<Message>('POST', chat(chatId, '/messages'), { form })
    },
    sendPoll: (
      chatId: string,
      body: Outgoing & { question: string; options: string[]; multiple: boolean },
    ) => post<Message>(chat(chatId, '/polls'), body),
    sendLocation: (chatId: string, body: Outgoing & { lat: number; lng: number; name?: string }) =>
      post<Message>(chat(chatId, '/location'), body),
    /** Looks up an address or the name of a place. Only for a person who presses Search. */
    findPlaces: (q: string, lang: string) => get<FoundAddress[]>('/v1/places', { q, lang }),
    sendContacts: (chatId: string, contacts: ContactCard[], txnId: string) =>
      post<Message>(chat(chatId, '/contacts'), { contacts, client_txn_id: txnId }),
    vote: (id: string, answers: string[]) => post<Message>(message(id, '/vote'), { answers }),
    /** Presses a button under the message of a bot. Its answer comes as a message. */
    pressButton: (id: string, button: string) => post<void>(message(id, '/press'), { button }),
    /** Joins the group that a message is an invitation to. */
    acceptInvite: (id: string) => post<void>(message(id, '/join')),
    /** Sends your own message again that failed. */
    retry: (id: string) => post<Message>(message(id, '/retry')),
    retryMedia: (id: string, ref: string) => post<Message>(message(id, '/retry-media'), { ref }),
    /** Keeps a picture of a video, drawn here because the core cannot read videos. */
    setPoster: (mediaId: string, jpeg: Blob) =>
      request<void>('PUT', `/v1/media/${enc(mediaId)}/poster`, { bytes: jpeg }),
    /** Keeps what is said in a recording; empty when nobody speaks. */
    setTranscript: (id: string, mediaId: string, text: string) =>
      put<Message>(message(id, `/transcripts/${enc(mediaId)}`), { text }),
    forward: (id: string, chatId: string, clientTxnId: string) =>
      post<Message>(message(id, '/forward'), { chat_id: chatId, client_txn_id: clientTxnId }),
    editMessage: (id: string, text: string) => patch<Message>(message(id), { text }),
    deleteMessage: (id: string) => del(message(id)),
    react: (id: string, key: string) => post<Message>(message(id, '/reactions'), { key }),
    unreact: (id: string, key: string) => del<Message>(message(id, `/reactions/${enc(key)}`)),
    bookmark: (id: string, on: boolean) =>
      request<Message>(on ? 'PUT' : 'DELETE', message(id, '/bookmark')),
    /** Gets new Instagram stories; WhatsApp sends its updates by itself. Can take a while. */
    refreshStatuses: () => post<void>('/v1/statuses/refresh'),
    /** Until when the updates of each person were looked at, here or in the app of the network. */
    statusSeen: async () => (await get<{ seen: Record<string, number> }>('/v1/statuses/seen')).seen,
    /** Remembers that updates were looked at. No network is told. */
    seeStatuses: (seen: Record<string, number>) => post<void>('/v1/statuses/seen', { seen }),
    historyImport: () => get<HistoryAnswer>('/v1/history'),
    setHistoryImport: (network: NetworkID, run: boolean, askPhone = false) =>
      post<HistoryAnswer>('/v1/history', { network, run, ask_phone: askPhone }),
    chatStats: (ids: string[]) =>
      get<Stats>(`/v1/stats/chats?${new URLSearchParams(ids.map((id) => ['chat_id', id]))}`),
    yearStats: (year: number) => get<YearStats>(`/v1/stats/years/${year}`),
    yearStory: (year: number) => get<YearStory>(`/v1/stats/years/${year}/story`),
    rules: () => get<ChatRule[]>('/v1/rules'),
    /** Adds a rule, or changes the one with its id. */
    saveRule: (rule: ChatRule | NewChatRule) => post<ChatRule>('/v1/rules', rule),
    removeRule: (id: string) => del<void>(`/v1/rules/${enc(id)}`),
    orderRules: (ids: string[]) => post<void>('/v1/rules/order', { ids }),
    /** Says what a rule would have done; changes nothing. */
    tryRule: (rule: NewChatRule) => post<ChatRuleTrial>('/v1/rules/try', rule),
    ruleLog: () => get<ChatRuleLog[]>('/v1/rules/log'),
    undoRule: (n: number) => post<Chat>(`/v1/rules/log/${n}/undo`),
    alertWords: () => get<{ words: string[] }>('/v1/alert-words').then((r) => r.words),
    setAlertWords: (words: string[]) =>
      put<{ words: string[] }>('/v1/alert-words', { words }).then((r) => r.words),
    /** Photos and videos, files or links of all chats, newest first. */
    shared: (query: SharedQuery) =>
      get<{ messages: Message[]; next_cursor: string }>('/v1/shared', { ...query }),
    pushKey: () => get<{ key: string }>('/v1/push').then((r) => r.key),
    pushDevice: (endpoint: string) =>
      post<{
        on: boolean
        preview: boolean
        lang?: string
        reads?: boolean
        mail?: boolean
        has_mail?: boolean
        events?: boolean
        before?: number
        zone?: string
        /** Whether this Atrium has calendars. */
        has_events?: boolean
      }>('/v1/push/devices/find', { endpoint }),
    setPushDevice: (
      device: PushSubscriptionJSON & {
        session: string
        preview: boolean
        lang: string
        mail: boolean
        reads: boolean
        /** Also of what begins in the calendars, `before` minutes ahead; -1 is never. */
        events: boolean
        before: number
        zone: string
      },
    ) => put<void>('/v1/push/devices', device),
    removePushDevice: (endpoint: string) => post<void>('/v1/push/devices/remove', { endpoint }),
    /** This page showed these messages, mails or calls itself: no notification has to follow here. */
    pushShown: (endpoint: string, ids: string[]) => post<void>('/v1/push/shown', { endpoint, ids }),
    testPush: (endpoint: string) => post<void>('/v1/push/test', { endpoint }),
    bookmarks: () => get<Message[]>('/v1/bookmarks'),

    calls: () => get<Call[]>('/v1/calls'),
    /** Calls that are over, newest first. */
    callHistory: ({ missed, ...query }: CallQuery) =>
      get<{ messages: Message[]; next_cursor: string }>('/v1/calls/history', {
        ...query,
        missed: missed ? 'true' : undefined,
      }),
    /** `client` names this window: only it gets the sound of the call. */
    startCall: (chatId: string, client: string, video: boolean) =>
      post<Call>(chat(chatId, '/call'), { client, video }),
    answerCall: (id: string, client: string) => post<Call>(call(id, '/answer'), { client }),
    /** Also declines a call that rings. */
    hangUpCall: (id: string, client: string) => post<void>(call(id, '/hangup'), { client }),
    /** A screen goes where the camera goes, so with `screen` comes `camera`. */
    setCall: (
      id: string,
      client: string,
      body: { muted?: boolean; camera?: boolean; screen?: boolean },
    ) => patch<void>(call(id), { client, ...body }),
    /** Waits until there is sound, a picture or a signal. Empty when there was none for a while. */
    callMedia: async (id: string, client: string, acked: number, signal: AbortSignal) =>
      (await raw('GET', call(id, '/media'), { query: { client, acked }, signal })).arrayBuffer(),
    sendCallMedia: async (
      id: string,
      client: string,
      frames: Uint8Array<ArrayBuffer>,
      signal: AbortSignal,
    ): Promise<void> => {
      const bytes = new Blob([frames])
      await raw('POST', call(id, '/media'), { query: { client }, bytes, signal })
    },

    scheduled: () => get<Scheduled[]>('/v1/scheduled'),
    schedule: (
      chatId: string,
      body: Outgoing & { text: string; send_at: number; cancel_on_reply: boolean },
    ) => post<Scheduled>(chat(chatId, '/scheduled'), body),
    patchScheduled: (id: string, body: { text?: string; send_at?: number }) =>
      patch<Scheduled>(`/v1/scheduled/${enc(id)}`, body),
    removeScheduled: (id: string) => del(`/v1/scheduled/${enc(id)}`),
    sendScheduled: (id: string) => post<Message>(`/v1/scheduled/${enc(id)}/send`),

    labels: () => get<Label[]>('/v1/labels'),
    saveLabel: ({ id, ...body }: Label) => put<Label>(`/v1/labels/${enc(id)}`, body),
    removeLabel: (id: string) => del(`/v1/labels/${enc(id)}`),
    reminders: () => get<Reminder[]>('/v1/reminders'),
    saveReminder: (id: string, body: Partial<Reminder>) =>
      put<Reminder>(`/v1/reminders/${enc(id)}`, body),
    removeReminder: (id: string) => del(`/v1/reminders/${enc(id)}`),

    contacts: (q?: string) => get<Contact[]>('/v1/contacts', { q, limit: 1000 }),
    renameContact: (id: string, name: string) =>
      patch<Contact>(`/v1/contacts/${enc(id)}`, { display_name: name }),
    mergeContacts: (contactIds: string[]) =>
      post<Contact>('/v1/contacts/merge', { contact_ids: contactIds }),
    unmergeContact: (id: string, identity: { account_id: string; remote_id: string }) =>
      post<{ contact: Contact; split: Contact }>(`/v1/contacts/${enc(id)}/unmerge`, {
        account_id: identity.account_id,
        remote_id: identity.remote_id,
      }),
    /** Null lets Atrium choose again. */
    chooseContactPhoto: (id: string, identity: { account_id: string; remote_id: string } | null) =>
      put<Contact>(
        `/v1/contacts/${enc(id)}/photo`,
        identity ? { account_id: identity.account_id, remote_id: identity.remote_id } : {},
      ),
    suggestions: () => get<MergeSuggestion[]>('/v1/contacts/suggestions'),
    dismissSuggestion: (id: string) => post<void>(`/v1/contacts/suggestions/${enc(id)}/dismiss`),

    search: (
      q: string,
      options: {
        limit?: number
        chatIds?: string[]
        contacts?: boolean
        signal?: AbortSignal
      } = {},
    ) =>
      request<SearchResult>('GET', '/v1/search', {
        query: {
          q,
          limit: options.limit ?? 30,
          chat_ids: options.chatIds?.join(','),
          contacts: options.contacts === false ? 'false' : undefined,
        },
        signal: options.signal,
      }),

    // Account and sync (optional).
    syncStatus: () => get<SyncStatus>('/v1/sync/status'),
    syncNow: () => post<SyncStatus>('/v1/sync/now'),
    syncMethod: (server: string) => get<SyncMethod>(`/v1/sync/method?server=${enc(server)}`),
    syncEmailStart: (body: { server: string; email: string }) =>
      post<SyncCodeSent>('/v1/sync/email/start', body),
    syncEmailVerify: (code: string) => post<{ exists: boolean }>('/v1/sync/email/verify', { code }),
    syncEmailCreate: (invite?: string) =>
      post<{ recovery_key: string }>('/v1/sync/email/create', { invite }),
    /** The code is for an account with two-step verification, as in the other sign-ins. */
    syncEmailUnlock: (recoveryKey: string, code?: string) =>
      post<SyncStatus>('/v1/sync/email/unlock', { recovery_key: recoveryKey, code }),
    syncSignUp: (c: SyncCredentials) => post<{ recovery_key: string }>('/v1/sync/signup', c),
    syncSignIn: (c: SyncCredentials) => post<SyncStatus>('/v1/sync/signin', c),
    syncRelogin: (password: string, code?: string) =>
      post<SyncStatus>('/v1/sync/relogin', { password, code }),
    syncSignOut: (removeLocal: boolean) =>
      post<SyncStatus>('/v1/sync/signout', { remove_local: removeLocal }),
    syncRecover: (c: SyncCredentials & { recovery_key: string }) =>
      post<{ recovery_key: string }>('/v1/sync/recover', c),
    syncStartOver: (c: { server: string; user: string }) =>
      post<{ wait_ms: number }>('/v1/sync/start-over/request', c),
    syncConfirmStartOver: (c: { server: string; user: string }) =>
      post<void>('/v1/sync/start-over/confirm', c),
    syncChangePassword: (body: {
      old_password?: string
      new_password: string
      revoke_others: boolean
      rotate?: boolean
    }) => post<{ recovery_key?: string }>('/v1/sync/password', body),
    /** Replaces the data key and the recovery key; the password proves it is you. */
    syncNewRecoveryKey: (password: string) =>
      post<{ recovery_key: string }>('/v1/sync/recovery-key', { password }),
    syncAcceptWarning: () => post<SyncStatus>('/v1/sync/warning/accept'),
    syncConfirmRecoveryKey: () => post<void>('/v1/sync/recovery-key/confirm'),
    syncDeleteAccount: () => del('/v1/sync/account'),
    syncCloud: () => get<SyncCloud>('/v1/sync/cloud'),
    /** Off signs its networks out and removes the chats there. */
    syncSetCloud: (on: boolean) => put<SyncCloud>('/v1/sync/cloud', { on }),
    /** Locked, it keeps the chats but cannot read them, and nothing comes in. */
    syncLockCloud: (locked: boolean) => put<SyncCloud>('/v1/sync/cloud', { locked }),
    /** The other computers and always-on Atriums whose chats can be shown now. */
    syncSources: () => get<SyncSource[]>('/v1/sync/sources'),
    /** Where the chats come from; an empty id is this computer. Every window starts again. */
    /** With `here` the networks of this computer show as well. */
    syncSetSource: (id: string, here = false) => put<SyncStatus>('/v1/sync/source', { id, here }),
    syncMove: () => get<SyncMove>('/v1/sync/move'),
    /** What can go to this always-on Atrium. */
    syncMoveChoices: (to: string) => get<SyncMoveChoice[]>(`/v1/sync/move/choices?to=${enc(to)}`),
    syncStartMove: (to: string, networks: string[]) =>
      post<SyncMove>('/v1/sync/move', { to, networks }),
    syncStopMove: () => del('/v1/sync/move'),
    syncPasskeys: () => get<SyncPasskey[]>('/v1/sync/passkeys'),
    syncRemovePasskey: (id: string) => del(`/v1/sync/passkeys/${enc(id)}`),
    syncTwoStep: () => get<SyncTwoStep>('/v1/sync/two-step'),
    syncTwoStepSecret: () => post<SyncStepSecret>('/v1/sync/two-step/secret'),
    /** Gives the backup codes. */
    syncTwoStepOn: (secret: string, code: string) =>
      post<{ codes: string[] }>('/v1/sync/two-step', { secret, code }),
    syncTwoStepCodes: () => post<{ codes: string[] }>('/v1/sync/two-step/codes'),
    syncTwoStepOff: () => del('/v1/sync/two-step'),
    syncDevices: () => get<SyncDevice[]>('/v1/sync/devices'),
    syncRevokeDevice: (id: string) => del(`/v1/sync/devices/${enc(id)}`),
    /** Signs a computer out and replaces the key (needs the password). */
    syncRevokeDeviceKey: (id: string, password: string) =>
      post<{ recovery_key: string }>(`/v1/sync/devices/${enc(id)}/revoke`, { password }),
    syncPairStart: (body: { server: string; user: string; label: string }) =>
      post<void>('/v1/sync/pair', body),
    syncPairStatus: () => get<SyncPairStatus>('/v1/sync/pair'),
    syncPairConfirm: (yes: boolean) => post<void>('/v1/sync/pair/confirm', { yes }),
    syncApprovals: (take = '') => get<SyncApproval[]>(`/v1/sync/approvals?take=${enc(take)}`),
    syncApprove: (id: string, code: string) =>
      post<void>(`/v1/sync/approvals/${enc(id)}/approve`, { code }),
    syncDeny: (id: string) => del(`/v1/sync/approvals/${enc(id)}`),
    syncSettings: () => get<Record<string, unknown>>('/v1/sync/settings'),
    syncPutSettings: (changes: Record<string, unknown>, from: string) =>
      put<void>('/v1/sync/settings', { changes, from }),
    syncBackgrounds: () => get<string[]>('/v1/sync/backgrounds'),
    /** The bytes of one, in base64. */
    syncBackground: (id: string) => get<{ data: string }>(`/v1/sync/backgrounds/${enc(id)}`),
    syncPutBackground: (id: string, data: string) =>
      put<void>(`/v1/sync/backgrounds/${enc(id)}`, { data }),
    syncRemoveBackground: (id: string) => del(`/v1/sync/backgrounds/${enc(id)}`),
    syncChatKeys: () => get<Record<string, string>>('/v1/sync/chat-keys'),
    syncOptions: (options: {
      device_settings?: boolean
      connect_skipped?: boolean
      mail_passwords?: boolean
      /** The id of a web mailbox whose page is signed in on this computer. */
      mail_signed_in?: string
      web_access?: boolean
      web_mail?: boolean
      /** A no to a browser that asked for mail. */
      web_mail_deny?: boolean
    }) => put<void>('/v1/sync/options', options),

    /**
     * Turns a relative media URL into one a browser element can load. With a width in CSS pixels
     * the core sends a cached thumbnail of a photo (never larger than the original), somewhat larger
     * than the place it goes in: that keeps text and faces in a photo sharp. Leave it out
     * for the full size, which the viewer and downloads need.
     */
    mediaUrl: (url: string, width?: number): string =>
      /^(data|blob|https?):/.test(url)
        ? url
        : mediaPath(
            url,
            width
              ? { w: String(Math.ceil(width * SHARPER * (window.devicePixelRatio || 1))) }
              : undefined,
          ),
    openStream: (handlers: StreamHandlers): StreamHandle =>
      transport.stream?.(handlers) ??
      openReconnectingStream((lastSeq) => transport.listen(lastSeq), handlers),
  }
}
