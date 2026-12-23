import { useEffect } from 'react'
import { getClient } from '@/api/session'
import type { Chat, StreamEvent } from '@/api/types'
import { buildConversations } from '@/lib/merge'
import { savePrefs, saveDrafts } from '@/lib/prefs'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import {
  applyChanges,
  desiredDoc,
  diffDoc,
  reconcile,
  type Changes,
  type Doc,
  type Names,
} from './mirror'
import { signedInMeanwhile } from './mailSignIns'
import { refreshSyncStatus, setSyncStatus, syncStatus, useSyncStatus } from './syncState'

const KNOWN = 'atrium.sync.known'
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
    this.toLocal.clear()
    this.toStable.clear()
    const state = useStore.getState()
    for (const c of buildConversations(Object.values(chats), state.contacts, Date.now())) {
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
 * drafts into the core's synced document, and takes what other computers changed
 * back. It does nothing visible. Mounted once, by App.
 */
export function SyncBridge() {
  const loaded = useStore((s) => s.loaded)
  const epoch = useStore((s) => s.epoch)
  // Made-up chats have an empty document: compared with it, everything looks removed elsewhere.
  const sample = useStore((s) => s.sample)

  useEffect(() => {
    if (!loaded || sample) return
    let alive = true
    const names = new NameBook()
    const known = loadKnown()
    let mirror: Doc = {} // what the core's document holds as far as we know
    let waiting: Changes = {} // remote changes that cannot be applied yet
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
      for (const [k, v] of Object.entries(changes)) {
        if (k in result.waiting) continue
        if (v === null) delete mirror[k]
        else mirror[k] = v
      }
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
      const changes = diffDoc(mirror, desired())
      if (Object.keys(changes).length === 0) return
      try {
        await getClient().syncPutSettings(changes)
      } catch {
        schedule() // the core was busy; try again
        return
      }
      for (const [k, v] of Object.entries(changes)) {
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

    function schedule(): void {
      if (!alive || !ready) return
      const now = Date.now()
      if (!firstDirty) firstDirty = now
      clearTimeout(pushTimer)
      pushTimer = setTimeout(
        () => void push(),
        Math.min(PUSH_DELAY, Math.max(0, firstDirty + PUSH_MAX_WAIT - now)),
      )
    }

    const start = async (): Promise<void> => {
      await refreshSyncStatus()
      if (!alive || !syncStatus()) return
      await names.refresh(useStore.getState().chats)
      const doc = (await getClient().syncSettings()) as Doc
      if (!alive) return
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
    void start().catch(() => undefined)

    // Events from the core: sync state and settings that came from another computer.
    const stream = getClient().openStream({
      onStatus: () => undefined,
      onEvent: (event: StreamEvent) => {
        if (event.type === 'sync.status') {
          setSyncStatus(event.data as Parameters<typeof setSyncStatus>[0])
        } else if (event.type === 'sync.settings' && ready) {
          const data = event.data as { changes?: Changes }
          if (data.changes) applyRemote(data.changes)
          void useStore.getState().loadAll()
        }
      },
    })

    // Local changes go out a moment after they settle.
    const unsubscribe = useStore.subscribe((state, before) => {
      if (state.prefs !== before.prefs || state.drafts !== before.drafts) schedule()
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
      clearTimeout(pushTimer)
      clearTimeout(namesTimer)
      clearInterval(retry)
      unsubscribe()
      stream.close()
    }
  }, [loaded, epoch, sample])

  // Only the app sees whether the page of a web mailbox is signed in; the core keeps the list.
  const todo = useSyncStatus()?.mail_sign_in
  const boxes = useStore((s) => s.mail.boxes)
  const web = useStore((s) => s.mail.web)
  const signedIn = todo ? signedInMeanwhile(todo, boxes, web) : null
  useEffect(() => {
    if (!signedIn) return
    void getClient()
      .syncOptions({ mail_signed_in: signedIn })
      .then(() => refreshSyncStatus())
      .catch(() => undefined)
  }, [signedIn])

  // A new computer asking to be approved: tell the person once.
  useEffect(() => {
    if (!loaded || sample || isWebVersion) return // a computer approves, a browser cannot
    const told = new Set<string>()
    const timer = setInterval(() => {
      const st = syncStatus()
      if (!st?.signed_in || st.state === 'needs_login' || document.visibilityState === 'hidden')
        return
      void getClient()
        .syncApprovals()
        .then((list) => {
          const fresh = list.find((a) => !told.has(a.id))
          if (!fresh) return
          told.add(fresh.id)
          const { showToast, openSettings } = useStore.getState()
          showToast('A new computer wants to sign in to your Atrium account', {
            action: { label: 'Review', run: () => openSettings('sync') },
          })
        })
        .catch(() => undefined)
    }, 8000)
    return () => clearInterval(timer)
  }, [loaded, epoch, sample])

  return null
}
