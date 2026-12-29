import { viaName } from '@/lib/accounts'
import type { CoreConnection, CoreStatus } from '@shared/ipc'
import type { StreamHandle } from '@/api/client'
import { Both } from '@/api/both'
import { createHttpClient, directTransport, type AtriumClient } from '@/api/http'
import { getClient, setClient } from '@/api/session'
import type {
  AgentAppCall,
  AgentRequest,
  AgentTrigger,
  Announcement,
  Call,
  Chat,
  ChatFilter,
  HistoryImport,
  LoginStep,
  Message,
  ChangeRefused,
  NewReaction,
  Reminder,
  StreamEvent,
  VoiceJob,
} from '@/api/types'
import { atriumInUse, busyPlace, showNotice } from '@/lib/front'
import { isPane, leads, startPlace } from '@/lib/page'
import { notify as notifyComputer } from '@/lib/notify'
import { wasShown } from '@/lib/shown'
import { codeToCopy, shouldNotify } from '@/lib/chats'
import { networkInfo } from '@/lib/networks'
import {
  notificationText,
  notificationTitle,
  reactionText,
  sentPhoto,
  summary,
  writerOf,
} from '@/lib/notification'
import { amendPile, pilePhoto, pileText, pileUp } from '@/lib/piles'
import { announceMessage } from '@/lib/arrivals'
import { isQuiet } from '@/lib/prefs'
import { td } from '@/lib/i18n'
import { loadLater } from '@/lib/later'
import { withHistory } from '@/lib/history'
import { isSwitching, settleSample } from '@/lib/sample'
import { playSound } from '@/lib/sound'
import { applyEvent, applyEvents, indexById, patchPast } from './reducers'
import { useCalendar } from './calendar'
import { chatKey } from './conversations'
import { conversationByKey, conversationKeyOfChat } from './selectors'
import { answerAgentApp } from './agentApp'
import { useHands } from '@/lib/handsfree'
import { autoText } from '@/lib/voiceText'
import { isWebVersion } from '@/lib/web'
import { useCalls } from '@/calls'
import { coderChanged } from '@/features/coder/useCoder'
import type { Get, Set } from './slice'
import type { Actions, AppState } from './types'

/** The chat that an extra page opens with. */
const startChat = (): string | undefined =>
  startPlace?.view === 'inbox' ? startPlace.key : undefined

type ConnectionActions = Pick<
  Actions,
  'connect' | 'retryCore' | 'loadAll' | 'showCopy' | 'handleEvent'
>

const TYPING_TTL_MS = 8000

let stream: StreamHandle | null = null
let sessionToken: string | null = null
let initialLoadStarted = false
/** Events that arrive while a full load is in flight; applied again on top of its snapshot. */
let loadsInFlight = 0
let duringLoad: StreamEvent[] = []

/**
 * Stream events wait here and are applied together, once per frame. A burst of hundreds of
 * messages then costs one store update and one render. A timer covers a covered or minimised
 * window, where frames do not run, so nothing is shown late or lost when it comes back.
 */
let queue: StreamEvent[] = []
let queuedIds = new Set<string>()
let flushScheduled = false

/** Until when events can be old ones, repeated after the connection was lost. */
let repeatsUntil = 0
const REPEAT_MS = 2000

/** Show a small first screen, then use the largest pages the core accepts. */
const FIRST_SCREEN = 100
const CHAT_PAGE = 1000

/**
 * A message from before what is loaded of its chat, such as an old photo that came in. Added on its
 * own it would leave a gap: older messages load from the oldest one that is there.
 */
export function isBeyond(state: AppState, event: StreamEvent): boolean {
  if (event.type !== 'message.upserted') return false
  const message = event.data as Message
  // Updates are read a whole day at once, and arrive from the newest person to the oldest.
  if (state.chats[message.chat_id]?.kind === 'status') return false
  const list = state.messages[message.chat_id]
  if (list?.some((m) => m.id === message.id)) return false
  const key = conversationKeyOfChat(state, message.chat_id)
  const line = key ? state.timelines[key] : undefined
  const own = state.timelines[chatKey(message.chat_id)] // this account shown on its own
  // All of it is there.
  if ([line, own].some((t) => t?.status === 'ready' && !t.hasMore)) return false
  const from = list?.[0]?.timestamp ?? state.chats[message.chat_id]?.last_message?.timestamp
  return from !== undefined && message.timestamp < from
}

/** Each list has its own cursor. Neither has to wait for the other or for the networks. */
async function fetchChats(
  client: AtriumClient,
  filter: ChatFilter,
  cursor?: string,
): Promise<Chat[]> {
  const chats: Chat[] = []
  do {
    const result = await client.chats({ filter, cursor, limit: CHAT_PAGE })
    chats.push(...result.chats)
    if (result.next_cursor === cursor) break
    cursor = result.next_cursor
  } while (cursor)
  return chats
}

function omitAll(chats: Record<string, Chat>, ids: string[]): Record<string, Chat> {
  const out = { ...chats }
  for (const id of ids) delete out[id]
  return out
}

export function createConnectionActions(set: Set, get: Get): ConnectionActions {
  function flushEvents(): void {
    flushScheduled = false
    if (queue.length === 0) return
    const batch = queue
    queue = []
    queuedIds = new Set()
    set((s) => {
      const beyond = new Set(batch.filter((e) => isBeyond(s, e)))
      const next = applyEvents(
        s,
        batch.filter((e) => !beyond.has(e)),
      )
      // Too old for the newest messages, but it can be what the old window shows.
      const old = [...beyond].map((e) => e.data as Message)
      return { ...next, past: patchPast(next.past, old) }
    })
  }

  function enqueue(event: StreamEvent): void {
    queue.push(event)
    if (flushScheduled) return
    flushScheduled = true
    requestAnimationFrame(flushEvents)
    setTimeout(flushEvents, 50)
  }

  /**
   * The window shows the newest chats as soon as they are there. Older chats, and the networks
   * (which can still be starting), come in behind it.
   */
  async function firstLoad(client: AtriumClient): Promise<void> {
    // Queue the visible inbox first, before background requests take up the connections.
    const inbox = Promise.all([
      client.accounts(),
      client.chats({ filter: 'inbox', limit: FIRST_SCREEN }),
      client.contacts(),
      client.labels(),
    ])
    const behind = Promise.all([
      client.networks().then((list) => set({ networks: indexById(list) })),
      client.suggestions().then((suggestions) => set({ suggestions })),
      client.health().then((health) => set({ health })),
      Promise.all([client.reminders(), client.scheduled()]).then(([reminders, scheduled]) => {
        flushEvents()
        set({ reminders: indexById(reminders), scheduled: indexById(scheduled) })
        set((s) => applyEvents(s, duringLoad))
      }),
    ])
    behind.catch(() => undefined) // reported by the await below, also when the chats fail first
    const [accounts, first, contacts, labels] = await inbox
    flushEvents() // events seen before the snapshot must not land on top of it
    set((s) => ({
      accounts: indexById(accounts),
      chats: { ...s.chats, ...indexById(first.chats) },
      contacts: indexById(contacts),
      labels: indexById(labels),
      loaded: true,
      loadError: null,
    }))
    set((s) => applyEvents(s, duringLoad))
    // The first picture with chats in it; scripts/startup.mjs measures up to here.
    requestAnimationFrame(() => {
      performance.mark('atrium:list')
      loadLater()
    })
    const openWanted = (): void => {
      const { activeKey, soloKey, timelines } = get()
      const key = activeKey ?? soloKey ?? startChat()
      if (key && !timelines[key]) get().openConversation(key)
    }
    openWanted()

    const [older, later] = await Promise.all([
      first.next_cursor ? fetchChats(client, 'inbox', first.next_cursor) : [],
      fetchChats(client, 'later'),
    ])
    flushEvents()
    const { copied } = get()
    if (copied) {
      // What was kept from last time makes room for how it is now, also when that is: gone.
      const now = new Set(first.chats.map((c) => c.id))
      const old = [...copied].filter((id) => !now.has(id))
      set((s) => ({ chats: omitAll(s.chats, old), copied: null }))
    }
    get().adoptChats([...older, ...later])
    set((s) => applyEvents(s, duringLoad))
    openWanted() // a window for one chat can be waiting for an older one
    await get().readStatuses()
    await behind
  }

  async function startSession(client: AtriumClient, token: string): Promise<void> {
    stream?.close()
    stream = null
    initialLoadStarted = false
    sessionToken = token
    setClient(client)
    set((s) => ({ coreStatus: 'ready', epoch: s.epoch + 1, loadError: null }))
    // Subscribe first, load second: nothing that happens in between can be missed.
    stream = client.openStream({
      onEvent: (event) => {
        if (event.type === 'history.updated' || event.type === 'history.network') {
          const news = event.data as HistoryImport
          set((s) => (s.history ? { history: withHistory(s.history, news) } : s))
          return
        }
        if (event.type === 'rules.updated') {
          set((s) => ({ rulesVersion: s.rulesVersion + 1 }))
          return
        }
        if (event.type === 'typed.updated') {
          const { chat_id: id } = event.data as { chat_id: string }
          set((s) => ({
            typedVersions: { ...s.typedVersions, [id]: (s.typedVersions[id] ?? 0) + 1 },
          }))
          return
        }
        if (event.type === 'hello') {
          // Also when loading failed: what could not be reached then can be now.
          if ((event.data as { resync?: boolean }).resync || get().loadError) void get().loadAll()
          return
        }
        get().handleEvent(event)
      },
      onStatus: (status) => {
        if (status === 'open' && initialLoadStarted) repeatsUntil = Date.now() + REPEAT_MS
        set({ streamOpen: status === 'open' })
        if (status === 'connecting' || initialLoadStarted) return
        initialLoadStarted = true
        void get().loadAll()
      },
    })
  }

  /**
   * Shows a notification, when the settings and the chat allow it. A chat has one: a
   * message comes below the ones that are not read yet, and so does a reaction. Whoever is busy in Atrium gets
   * it there, without a sound, unless that chat is open.
   */
  function notify(message: Message, chat: Chat, isNew: boolean, reaction?: NewReaction): void {
    const state = get()
    const now = Date.now()
    const wanted = shouldNotify({
      isNew,
      message,
      chat,
      now,
      enabled: true,
      channels: state.prefs.channelsInInbox,
      labels: state.labels,
    })
    if (!wanted) return
    const place = busyPlace()
    if (place && !reaction) wasShown([message.id])
    if (!state.prefs.notifications || isQuiet(state.prefs, now)) return
    const key = conversationKeyOfChat(state, chat.id) ?? ''
    if (place?.open.includes(key)) return
    if (!place) playSound(state.prefs.chats[key]?.sound ?? state.prefs.sound)
    const preview = state.prefs.notificationPreview
    const network = networkInfo(state.networks, chat.network)
    const via = viaName(state.accounts, chat.account_id, network.name)
    const text = reaction
      ? reactionText(reaction, chat, preview)
      : notificationText(message, chat, preview)
    const count = reaction
      ? 1
      : pileUp(chat.id, {
          id: message.id,
          text: summary(message, preview),
          writer: writerOf(message, chat),
          photo: sentPhoto(message),
        })
    const body = !preview && count > 1 ? `${count} new messages` : text
    const payload = {
      title: notificationTitle(chat, via, preview ? count : 1, preview ? message.alert?.word : ''),
      body: preview ? pileText(chat.id, reaction && text) : body,
      chatId: chat.id,
    }
    const face = {
      name: chat.title,
      seed: chat.contact_id ?? chat.id,
      url: chat.avatar_url || message.sender.avatar_url,
      network: chat.network,
    }
    if (place) return showNotice(place, { ...payload, tag: chat.id, key, face })
    notifyComputer(payload, undefined, face, preview && !reaction ? pilePhoto(chat.id) : undefined)
  }

  function onCoreStatus(status: CoreStatus): void {
    // The page loads again in a moment; until then it must not mix the two sets of chats.
    if (isSwitching()) return
    switch (status.state) {
      case 'starting':
        set({ coreStatus: 'connecting' })
        break
      case 'restarting':
        stream?.close()
        stream = null
        set({
          coreStatus: 'restarting',
          coreMessage: status.reason,
          streamOpen: false,
        })
        break
      case 'failed':
        set({ coreStatus: 'failed', coreMessage: status.message })
        break
      case 'ready':
        if (status.connection.token !== sessionToken) void adopt(status.connection)
        break
    }
  }

  async function adopt(connection: CoreConnection): Promise<void> {
    const sample = !!connection.sample
    // The other windows follow the main one.
    if (window.atrium && leads(get()) && settleSample(sample)) return
    set({ sample })
    sessionToken = connection.token // so nobody starts a second session while this one asks
    const client = await clientFor(connection)
    // The core started again meanwhile.
    if (sessionToken === connection.token) await startSession(client, connection.token)
  }

  /** The client for the chats that the app shows: those of one Atrium, or with this computer beside it. */
  async function clientFor(connection: CoreConnection): Promise<AtriumClient> {
    const client = createHttpClient(connection)
    // A core without sync, or one that is not ready yet: the page starts as it always did.
    const status = await client.syncStatus().catch(() => null)
    if (!status?.follow?.here) return client
    const both = new Both(directTransport(connection), directTransport(connection, true), true)
    return createHttpClient(connection, both)
  }

  return {
    async connect(client) {
      if (client) return startSession(client, crypto.randomUUID())
      const bridge = window.atrium
      if (!bridge) {
        // npm run dev:web: a browser tab next to a demo core.
        const dev = import.meta.env.VITE_ATRIUM_CORE as string | undefined
        if (dev) await adopt(JSON.parse(dev) as CoreConnection)
        else set({ coreStatus: 'failed', coreMessage: 'Open Atrium as a desktop app.' })
        return
      }
      bridge.onCoreStatus(onCoreStatus)
      try {
        const connection = await bridge.getConnection()
        // The status above can have said it first: a second session would load everything again.
        if (connection.token !== sessionToken) await adopt(connection)
      } catch (error) {
        set({
          coreStatus: 'failed',
          coreMessage: error instanceof Error ? error.message : 'Could not start the core',
        })
      }
    },

    async retryCore() {
      set({ coreStatus: 'connecting', coreMessage: '' })
      await window.atrium?.restartCore()
    },

    showCopy({ accounts, chats, contacts, labels }) {
      set({
        accounts: indexById(accounts),
        chats: indexById(chats),
        contacts: indexById(contacts),
        labels: indexById(labels),
        copied: new Set(chats.map((c) => c.id)),
        loaded: true,
      })
    },

    async loadAll() {
      const client = getClient()
      loadsInFlight += 1
      void useCalls.getState().load()
      if (!get().soloKey) {
        if (!isWebVersion && leads(get())) {
          void get().loadAgentRequests()
          void useHands.getState().connected()
        }
        void get().loadMail()
        void useCalendar.getState().load()
      }
      try {
        if (!get().loaded || get().copied) {
          await firstLoad(client)
          return
        }
        const [
          networks,
          accounts,
          inbox,
          later,
          contacts,
          suggestions,
          health,
          labels,
          reminders,
          scheduled,
        ] = await Promise.all([
          client.networks(),
          client.accounts(),
          fetchChats(client, 'inbox'),
          fetchChats(client, 'later'),
          client.contacts(),
          client.suggestions(),
          client.health(),
          client.labels(),
          client.reminders(),
          client.scheduled(),
        ])
        // The list is already on screen (after a lost connection): replace it in one go, so
        // the older chats do not disappear for a moment.
        // The snapshot has no archived chats; keep the ones that were opened.
        flushEvents() // events seen before the snapshot must not land on top of it
        const archived = Object.values(get().chats).filter((c) => c.archived)
        set({
          networks: indexById(networks),
          accounts: indexById(accounts),
          chats: indexById([...archived, ...inbox, ...later]),
          contacts: indexById(contacts),
          suggestions,
          health,
          labels: indexById(labels),
          reminders: indexById(reminders),
          scheduled: indexById(scheduled),
          loadError: null,
        })
        set((s) => applyEvents(s, duringLoad))
        const key = get().activeKey ?? get().soloKey
        const lanes = key
          ? (conversationByKey(get(), key, Date.now())?.chatIds ?? [])
              .map(chatKey)
              .filter((k) => get().timelines[k])
          : []
        // What came in meanwhile is not in the other chats. They load again when they open, and
        // start from what is loaded then, so nothing in between is skipped.
        const open = new Set([key, ...lanes])
        set((s) => ({
          timelines: Object.fromEntries(Object.entries(s.timelines).filter(([k]) => open.has(k))),
        }))
        // The open one, and each of its accounts that was shown on its own.
        for (const k of open) if (k) void get().loadTimeline(k)
      } catch (error) {
        set({ loadError: error instanceof Error ? error.message : 'Could not load your data' })
      } finally {
        loadsInFlight -= 1
        if (loadsInFlight === 0) duringLoad = []
      }
    },

    handleEvent(event: StreamEvent) {
      const state = get()
      if (event.type === 'login.updated') {
        const step = event.data as LoginStep
        if (state.login.step?.login_id === step.login_id) {
          set({ login: { ...state.login, step } })
        }
        return
      }
      if (event.type === 'source.changed') {
        // Everything on screen came from somewhere else. Unsent text goes out or is kept first.
        location.reload()
        return
      }
      if (event.type === 'calendar.changed') {
        if (!state.soloKey) useCalendar.getState().changed()
        return
      }
      if (event.type.startsWith('mail.')) {
        state.mailEvent(event, Date.now() < repeatsUntil)
        return
      }
      if (event.type === 'status.seen') {
        state.adoptStatusSeen((event.data as { seen: Record<string, number> }).seen)
        return
      }
      if (event.type === 'call.updated') {
        useCalls.getState().changed(event.data as Call)
        return
      }
      if (event.type === 'coder.updated') {
        coderChanged((event.data as { chat_id: string }).chat_id)
        return
      }
      if (event.type === 'agent.request') {
        if (leads(state)) state.agentRequestChanged(event.data as AgentRequest)
        return
      }
      if (event.type === 'agent.trigger') {
        const { problem, paused, chat } = event.data as AgentTrigger
        // What waits goes by itself later; only what needs the person is worth a word.
        if (problem && !problem.startsWith('Waits') && leads(state))
          state.showToast(`${chat}: ${td(problem)}`, { tone: paused ? 'error' : undefined })
        return
      }
      if (event.type === 'handsfree.say') {
        if (leads(state)) useHands.getState().announced(event.data as Announcement)
        return
      }
      if (event.type === 'handsfree.job') {
        useHands.getState().jobChanged(event.data as VoiceJob)
        return
      }
      if (event.type === 'agent.app') {
        // One page answers: the main one.
        if (leads(state)) void answerAgentApp(event.data as AgentAppCall, get, set)
        return
      }
      if (event.type === 'reminder.fired' && leads(state)) {
        const reminder = event.data as Reminder
        const text = reminder.note || reminder.text || 'You asked to be reminded'
        if (!atriumInUse()) {
          notifyComputer({
            title: `Reminder: ${reminder.chat_title ?? 'chat'}`,
            body: state.prefs.notificationPreview ? text : 'You asked to be reminded',
            chatId: reminder.chat_id,
            tag: `reminder:${reminder.id}`, // next to the one of its chat
          })
        }
        state.showToast(`Reminder: ${reminder.chat_title ?? 'chat'}`, {
          action: { label: 'Open', run: () => void get().openReminder(reminder) },
        })
        if (!isQuiet(state.prefs, Date.now())) playSound(state.prefs.sound)
      }
      if (event.type === 'message.upserted' && leads(state)) {
        const message = event.data as Message
        const known =
          queuedIds.has(message.id) ||
          !!state.past?.messages.some((m) => m.id === message.id) ||
          state.messages[message.chat_id]?.some(
            (m) =>
              // A line such as "could not be read" did not notify: what takes its place is new.
              (m.id === message.id && m.kind !== 'notice') ||
              (!!message.client_txn_id && m.client_txn_id === message.client_txn_id),
          )
        const chat = state.chats[message.chat_id]
        if (known && chat) {
          const text = summary(message, state.prefs.notificationPreview)
          amendPile(chat.id, message.id, message.deleted ? null : text)
        }
        const key = message.agent ? conversationKeyOfChat(state, message.chat_id) : null
        const folded = !!key && !!state.prefs.chats[key]?.hideAgents
        if (chat && !folded) notify(message, chat, !known)
        const code =
          state.prefs.copyCodes && !known && chat && codeToCopy(message, chat, Date.now())
        if (code) {
          if (window.atrium) {
            window.atrium.copyText(code)
            state.showToast('Code copied')
          } else if (isWebVersion && document.hasFocus()) {
            // A browser may refuse this until somebody clicks. The code is in the message then.
            navigator.clipboard?.writeText(code).then(
              () => state.showToast('Code copied'),
              () => undefined,
            )
          }
        }
      }
      if (event.type === 'message.upserted') announceMessage(event.data as Message)
      if (event.type === 'message.upserted') autoText(event.data as Message)
      if (event.type === 'change.refused') {
        const { chat_id, action } = event.data as ChangeRefused
        // Every window hears it; one beside the main one only tells about the chat that is open there.
        const open = state.soloKey ?? (isPane ? null : state.activeKey)
        if (leads(state) || conversationKeyOfChat(state, chat_id) === open)
          get().showToast(
            action === 'edit'
              ? 'Your change was not sent. The others still see the old text.'
              : 'The message was not deleted for the others. They can still see it.',
            { tone: 'error' },
          )
        return
      }
      if (event.type === 'reaction.added') {
        const reaction = event.data as NewReaction
        const { message, name, timestamp } = reaction
        const chat = state.chats[message.chat_id]
        if (chat && state.prefs.notifyReactions && leads(state)) {
          // The rules for a message count for a reaction too, as if it was one.
          const as: Message = {
            ...message,
            kind: 'text',
            timestamp,
            sender: { id: '', name, is_me: false },
          }
          notify(as, chat, true, reaction)
        }
        return
      }
      if (event.type === 'message.upserted') {
        const { id, kind } = event.data as Message
        if (kind !== 'notice') queuedIds.add(id)
      }
      if (loadsInFlight > 0) duringLoad.push(event)
      enqueue(event)
      if (event.type === 'typing') {
        const { chat_id, typing, timeout_ms } = event.data as {
          chat_id: string
          typing: boolean
          timeout_ms?: number
        }
        if (typing) {
          // How long it counts without a repeat differs per network.
          const ttl = Math.max(timeout_ms ?? 0, TYPING_TTL_MS)
          setTimeout(() => {
            const entry = get().typing[chat_id]
            if (entry && Date.now() - entry.at >= ttl - 100) {
              set((s) =>
                applyEvent(s, { seq: 0, type: 'typing', data: { chat_id, typing: false } }),
              )
            }
          }, ttl)
        }
      }
    },
  }
}
