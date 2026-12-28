import { createHttpClient } from '@/api/http'
import { reopen } from '@/lib/webUpdate'
import { useStore } from '@/store'
import { visibleConversations } from '@/store/selectors'
import type { AppState, ListCopy } from '@/store/types'
import { useLock } from '@/lib/appLock'
import { leads } from '@/lib/page'
import { ApiError } from '@/api/client'
import { isSignedOut, keepCloud } from './account'
import { fromBase64, openCopy, sealCopy, text, toBase64, utf8 } from './crypto'
import { Home } from './home'
import { MEDIA_BASE, serveMedia } from './media'
import { sessionEnded } from './runtime'
import { drawPicture, rememberEmptyPane, takeTapped, writePicture, type Shows } from './picture'
import {
  chosenComputer,
  COPY,
  COPY_DAYS,
  COPY_ON,
  COPY_SKIP,
  dropCopy,
  keepsCopy,
  skipsCopy,
  type WebSession,
} from './session'
import { Tunnel } from './tunnel'

/**
 * The top of the chat list, kept in this browser so that it is there before the connection is.
 * Only with "Stay signed in", and until the person turns it off. It is in localStorage, so
 * signing out clears it with everything else. The key comes from that of the account, which is in
 * the same browser: the seal keeps it from the server and from who gets the copy alone.
 */

const CHATS = 100
const SAVE_AFTER = 10_000
/**
 * Raise it when an older copy would break the list. Not the build: an update of the page would then
 * cost everybody the fast start, and chats from an older computer can miss new fields as well.
 */
const FORMAT = 1
/** With a network but without an answer for this long, the page says that something is wrong. */
const PATIENCE = 15_000
const TRY_AGAIN = 1000

interface Stored extends ListCopy {
  format: number
  at: number
}

export { keepsCopy }

export function setKeepsCopy(on: boolean): void {
  localStorage.setItem(COPY_ON, on ? '1' : '0')
  if (!on) dropCopy()
  saveNow() // when it is off, this only notes that there is nothing kept
}

/** What the list shows of the newest chats, and nothing of the others. */
export function listOf(state: Pick<AppState, keyof ListCopy>): ListCopy {
  const chats = Object.values(state.chats)
    .filter((c) => !c.archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.last_activity_at - a.last_activity_at)
    .slice(0, CHATS)
    // Messages that go away by themselves must not stay behind here.
    .map((c) => (c.disappearing ? { ...c, last_message: undefined, last_reaction: undefined } : c))
  const people = new Set(chats.map((c) => c.contact_id))
  return {
    accounts: Object.values(state.accounts),
    chats,
    contacts: Object.values(state.contacts).filter((c) => people.has(c.id)),
    labels: Object.values(state.labels),
  }
}

export function writeCopy(session: WebSession, host: string, list: ListCopy): void {
  if (!keepsCopy()) return
  try {
    const stored: Stored = { ...list, format: FORMAT, at: Date.now() }
    const sealed = sealCopy(session.dataKey, host, utf8(JSON.stringify(stored)))
    localStorage.setItem(COPY, toBase64(sealed))
  } catch {
    localStorage.removeItem(COPY) // no room: rather none than an old one
  }
}

export function readCopy(session: WebSession, host: string): ListCopy | null {
  try {
    const raw = keepsCopy() && localStorage.getItem(COPY)
    if (!raw) return null
    const stored = JSON.parse(text(openCopy(session.dataKey, host, fromBase64(raw)))) as Stored
    const age = Date.now() - stored.at
    if (stored.format === FORMAT && age >= 0 && age < COPY_DAYS && stored.accounts.length)
      return stored
  } catch {
    // Made with another key or for another computer.
  }
  dropCopy()
  return null
}

let saveNow: () => void = () => undefined

/** What the picture shows of each chat in it, as text, to see whether it is still right. */
const topOf = (list: ListCopy): string => JSON.stringify(list.chats.slice(0, 30))

/** The start of the app: the whole list from its top, with nothing over it. */
const showsInbox = (s: AppState): boolean =>
  s.view === 'inbox' &&
  s.tab === 'all' &&
  !s.networkFilter &&
  !s.labelFilter &&
  !s.communityFilter &&
  s.selected.length === 0 &&
  s.side?.type !== 'find'

/** The same as in the copy: no mail, and no words that go away by themselves. */
function showsOf(s: AppState): (key: string) => Shows {
  const chats = new Map(visibleConversations(s, Date.now()).map((c) => [c.key, c.chats]))
  return (key) => {
    const of = chats.get(key)
    return !of ? 'nothing' : of.some((c) => c.disappearing) ? 'name' : 'all'
  }
}

/** Keeps the copy up to date while the page is open. */
export function followCopy(session: WebSession, host: string): void {
  // Another window or a pane shows something else, and would throw away the picture of its tab.
  if (!leads(useStore.getState())) return
  let timer: ReturnType<typeof setTimeout> | undefined
  let dirty = true
  let drawn = ''
  const savePicture = (s: AppState): void => {
    // Behind a passcode the next visit starts with the lock.
    const html = !useLock.getState().on && showsInbox(s) ? drawPicture(showsOf(s)) : null
    const top = topOf(listOf(s))
    // While a page or a filter is open the one before is still good, unless a chat changed.
    if (html || top !== drawn || useLock.getState().on) writePicture(session, host, html)
    if (html) drawn = top
  }
  setTimeout(rememberEmptyPane, 1000)
  saveNow = () => {
    clearTimeout(timer)
    timer = undefined
    const s = useStore.getState()
    if (!keepsCopy()) dirty = true
    // Another tab can have gone to another computer.
    else if (s.loaded && !s.copied && chosenComputer() === host) {
      if (dirty) writeCopy(session, host, listOf(s))
      dirty = false
      savePicture(s)
    }
  }
  useStore.subscribe((s, before) => {
    if (
      s.chats === before.chats &&
      s.accounts === before.accounts &&
      s.contacts === before.contacts &&
      s.labels === before.labels
    )
      return
    dirty = true
    timer ??= setTimeout(() => saveNow(), SAVE_AFTER)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveNow()
  })
  window.addEventListener('pagehide', () => saveNow())
}

let started: boolean | undefined

/**
 * Shows the list of last time and connects behind it: what the person does until then waits for
 * the connection. False when there is nothing to show; the page then connects first.
 */
export const startFromCopy = (session: WebSession): boolean => (started ??= start(session))

function start(session: WebSession): boolean {
  const tapped = takeTapped()
  const skip = skipsCopy()
  sessionStorage.removeItem(COPY_SKIP)
  const host = chosenComputer()
  // Without the worker there, such as after a reload around it, photos would stay empty.
  if (skip || !host || !navigator.serviceWorker?.controller) return false
  const copy = readCopy(session, host)
  if (!copy) return false

  const early = window.atriumEarly
  delete window.atriumEarly
  const tunnel = new Tunnel(session, host, early?.host === host ? early.line : undefined)
  tunnel.onSignedOut = sessionEnded
  tunnel.onUnreachable = () => void keepCloud(session).catch(() => undefined)
  const home = new Home(session, tunnel)
  void serveMedia(home.tunnelFor, home.beside)
  const store = useStore.getState()
  store.showCopy(copy)
  void store.connect(
    createHttpClient({ baseUrl: MEDIA_BASE, token: '', version: '' }, home.transport),
  )
  followCopy(session, host)
  reopen()
  if (tapped) useStore.getState().openConversation(tapped)
  void reach(tunnel).then((reached) => {
    if (reached) return void home.look()
    sessionStorage.setItem(COPY_SKIP, '1')
    location.reload()
  })
  return true
}

/**
 * A phone often opens the page before it has a network again, so the list stays while this tries.
 * False when it has to go: the server says the computer is not there, or nobody answers.
 */
async function reach(tunnel: Tunnel): Promise<boolean> {
  let until = Date.now() + PATIENCE
  for (;;) {
    try {
      await tunnel.connect()
      return true
    } catch (error) {
      if (isSignedOut(error)) return true // the page starts again by itself
      const { messages, held } = useStore.getState()
      // Something was sent already. It stays on the screen, and the app keeps trying.
      if (Object.keys(messages).length > 0 || Object.keys(held).length > 0) return true
      if (!navigator.onLine) until = Date.now() + PATIENCE
      else if (Date.now() > until || (error instanceof ApiError && error.code !== 'offline'))
        return false
    }
    await new Promise((r) => setTimeout(r, TRY_AGAIN))
  }
}
