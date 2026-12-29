import { getClient } from '@/api/session'
import { ApiError } from '@/api/client'
import type { Chat, StreamEvent } from '@/api/types'
import { allConversations } from '@/store/selectors'
import { savePrefs, saveDrafts } from '@/lib/prefs'
import { useStore } from '@/store'
import {
  applyChanges,
  desiredDoc,
  diffDoc,
  mirrored,
  putKnown,
  reconcile,
  type Changes,
  type Doc,
  type Names,
} from './mirror'
import { startPictureBridge } from './pictureBridge'
import { refreshSyncStatus, setSyncStatus, syncStatus } from './syncState'

const KNOWN = 'atrium.sync.known'
/** How long to wait when the settings could not be read. */
const READ_AGAIN = 3000
/** The name of this window or tab, to know its own changes by. */
const ME = Math.random().toString(36).slice(2)
const PUSH_DELAY = 1200
const PUSH_MAX_WAIT = 6000

/** Keys that were in the document the last time, so a missing one means "removed elsewhere". */
function loadKnown(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(KNOWN) ?? '[]') as unknown
    return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

function saveKnown(known: Set<string>): void {
  try {
    localStorage.setItem(KNOWN, JSON.stringify([...known]))
  } catch {
    // Without it a removal made elsewhere is treated as a new local key once; nothing is lost.
  }
}

/** True while the person has the cursor in the writing field of that conversation. */
function typingIn(localKey: string): boolean {
  const el = document.activeElement
  if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return false
  if (!el.closest('.composer')) return false
  return useStore.getState().activeKey === localKey
}

/** The names of conversations on every computer, from the core. */
class NameBook implements Names {
  private byChat: Record<string, string> = {}
  private toLocal = new Map<string, string>()
  private toStable = new Map<string, string>()

  async refresh(chats: Record<string, Chat>): Promise<void> {
    this.byChat = await getClient().syncChatKeys()
    this.rebuild(chats)
  }

  /** For chats that came on the screen since: the core named all of its chats already. */
  rebuild(chats: Record<string, Chat>): void {
    this.toLocal.clear()
    this.toStable.clear()
    const state = useStore.getState()
    for (const c of allConversations({ chats, contacts: state.contacts }, Date.now())) {
      const names = c.chatIds.map((id) => this.byChat[id]).filter((k): k is string => !!k)
      const first = names.sort()[0]
      if (!first) continue
      this.toStable.set(c.key, first)
      this.toLocal.set(first, c.key)
      for (const n of names) this.toLocal.set(n, c.key)
    }
  }

  stable = (localKey: string): string | null => this.toStable.get(localKey) ?? null
  local = (stableKey: string): string | null => this.toLocal.get(stableKey) ?? null
}

/**
 * Mirrors the settings the person chose, snippets, per-conversation choices and
 * drafts into the core's synced document, and takes over what changed on other
 * computers, and on other screens of this one. Returns how to stop.
 */
export function startSettingsBridge(): () => void {
  let alive = true
  const names = new NameBook()
  const pictures = startPictureBridge()
  const known = loadKnown()
  let mirror: Doc = {} // what the core's document holds as far as we know
  let waiting: Changes = {} // remote changes that cannot be applied yet
  const refused = new Set<string>() // the core does not know these keys
  let ready = false
  let pushTimer: ReturnType<typeof setTimeout> | undefined
  let firstDirty = 0
  let namesTimer: ReturnType<typeof setTimeout> | undefined

  const deviceSettings = (): boolean => syncStatus()?.device_settings ?? false

  const applyRemote = (changes: Changes): void => {
    const state = useStore.getState()
    const result = applyChanges(
      { prefs: state.prefs, drafts: state.drafts },
      changes,
      deviceSettings(),
      { stable: names.stable, local: names.local, typing: typingIn },
    )
    mirror = mirrored(mirror, changes, result)
    waiting = { ...waiting }
    for (const k of result.done) delete waiting[k]
    Object.assign(waiting, result.waiting)
    if (!result.changed) return
    if (result.state.prefs !== state.prefs) savePrefs(result.state.prefs)
    if (result.state.drafts !== state.drafts) saveDrafts(result.state.drafts)
    useStore.setState({ prefs: result.state.prefs, drafts: result.state.drafts })
  }

  const desired = (): Doc => {
    const s = useStore.getState()
    const doc = desiredDoc({ prefs: s.prefs, drafts: s.drafts }, deviceSettings(), names)
    // Not applied yet is not the same as removed here.
    for (const [k, v] of Object.entries(waiting)) if (v !== null && !(k in doc)) doc[k] = v
    return doc
  }

  const push = async (): Promise<void> => {
    pushTimer = undefined
    firstDirty = 0
    if (!alive || !ready) return
    const changes = Object.fromEntries(
      Object.entries(diffDoc(mirror, desired())).filter(([k]) => !refused.has(k)),
    )
    if (Object.keys(changes).length === 0) return
    try {
      await putKnown(changes, (all) => getClient().syncPutSettings(all, ME), refused)
    } catch {
      schedule() // the core was busy; try again
      return
    }
    for (const [k, v] of Object.entries(changes)) {
      if (refused.has(k)) continue
      if (v === null) {
        delete mirror[k]
        known.delete(k)
      } else {
        mirror[k] = v
        known.add(k)
      }
    }
    saveKnown(known)
  }

  function schedule(delay = PUSH_DELAY): void {
    if (!alive || !ready) return
    const now = Date.now()
    if (!firstDirty) firstDirty = now
    clearTimeout(pushTimer)
    pushTimer = setTimeout(
      () => void push(),
      Math.min(delay, Math.max(0, firstDirty + PUSH_MAX_WAIT - now)),
    )
  }

  /** What came while the document was read. */
  let early: Changes[] | null = null
  let again = false

  const read = async (): Promise<void> => {
    await refreshSyncStatus()
    if (!alive) return
    if (!syncStatus()) await getClient().syncStatus() // says why there is none
    await names.refresh(useStore.getState().chats)
    const doc = (await getClient().syncSettings()) as Doc
    if (!alive) return
    if (ready) {
      applyRemote(diffDoc(mirror, doc))
      return
    }
    const s = useStore.getState()
    const local = desiredDoc({ prefs: s.prefs, drafts: s.drafts }, deviceSettings(), names)
    const { apply, push: mine } = reconcile(doc, local, known)
    mirror = { ...doc }
    applyRemote(apply)
    for (const k of Object.keys(doc)) known.add(k)
    saveKnown(known)
    ready = true
    if (Object.keys(mine).length > 0) schedule()
  }

  /** Reads until it works: before that nobody hears that the person reads or types. */
  const readAll = async (): Promise<void> => {
    if (early) {
      again = true // changes can have been missed since it started
      return
    }
    early = []
    while (alive) {
      try {
        again = false
        await read()
        if (!again) break
      } catch (error) {
        // A core without sync has no settings to wait for.
        if (error instanceof ApiError && error.status === 404) break
        await new Promise((r) => setTimeout(r, READ_AGAIN))
      }
    }
    const missed = early
    early = null
    if (!alive) return
    if (ready) for (const changes of missed) applyRemote(changes)
    useStore.getState().settingsIn()
  }

  // Events from the core: sync state, and settings that changed on another computer or screen.
  const stream = getClient().openStream({
    onStatus: () => undefined,
    onEvent: (event: StreamEvent) => {
      if (event.type === 'hello') {
        const { resync } = event.data as { resync?: boolean }
        pictures.look()
        // What changed while nobody listened can be a chat that is read privately now.
        if (resync) useStore.setState({ settled: false })
        // Only now, so that nothing can change unseen between reading and listening.
        if (resync || !ready) void readAll()
      } else if (event.type === 'sync.status') {
        setSyncStatus(event.data as Parameters<typeof setSyncStatus>[0])
      } else if (event.type === 'sync.backgrounds') {
        pictures.look()
      } else if (event.type === 'sync.settings' || event.type === 'sync.settings.here') {
        const { changes, from } = event.data as { changes?: Changes; from?: string }
        if (!changes || from === ME) return
        if (early) early.push(changes)
        else if (ready) applyRemote(changes)
        if (ready && event.type === 'sync.settings') void useStore.getState().loadAll()
      }
    },
  })

  // Local changes go out a moment after they settle.
  const unsubscribe = useStore.subscribe((state, before) => {
    if (state.prefs !== before.prefs || state.drafts !== before.drafts) {
      // Reading privately counts at once: the core looks at it when an answer goes out, and a phone
      // can put the page to sleep right after.
      const { chats, hideReceipts, hideTyping, readOnAnswer, storyViews } = state.prefs
      const privacy =
        chats !== before.prefs.chats ||
        hideReceipts !== before.prefs.hideReceipts ||
        hideTyping !== before.prefs.hideTyping ||
        readOnAnswer !== before.prefs.readOnAnswer ||
        storyViews !== before.prefs.storyViews
      schedule(privacy ? 0 : PUSH_DELAY)
    }
    // An older chat came in, or one was found: its choices count before it opens.
    if (
      state.chats !== before.chats &&
      Object.keys(waiting).some((k) => k.startsWith('chatpref:')) &&
      Object.keys(state.chats).length !== Object.keys(before.chats).length
    ) {
      names.rebuild(state.chats)
      applyRemote(waiting)
    }
    if (ready && (state.chats !== before.chats || state.contacts !== before.contacts)) {
      clearTimeout(namesTimer)
      namesTimer = setTimeout(() => {
        void names.refresh(useStore.getState().chats).then(() => {
          if (Object.keys(waiting).length > 0) applyRemote(waiting)
          schedule()
        })
      }, 2000)
    }
  })

  // Text waiting for the person to stop typing goes in later.
  const retry = setInterval(() => {
    if (ready && Object.keys(waiting).length > 0) applyRemote(waiting)
  }, 3000)

  return () => {
    alive = false
    pictures.stop()
    clearTimeout(pushTimer)
    clearTimeout(namesTimer)
    clearInterval(retry)
    unsubscribe()
    stream.close()
  }
}
