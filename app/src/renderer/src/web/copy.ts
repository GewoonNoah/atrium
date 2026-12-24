import { createHttpClient } from '@/api/http'
import { reopen } from '@/lib/webUpdate'
import { useStore } from '@/store'
import type { AppState, ListCopy } from '@/store/types'
import { ApiError } from '@/api/client'
import { isSignedOut, keepCloud } from './account'
import { fromBase64, openCopy, sealCopy, text, toBase64, utf8 } from './crypto'
import { Home } from './home'
import { MEDIA_BASE, serveMedia } from './media'
import { sessionEnded } from './runtime'
import { chosenComputer, COPY, staysSignedIn, type WebSession } from './session'
import { Tunnel } from './tunnel'

/**
 * The top of the chat list, kept in this browser so that it is there before the connection is.
 * Only with "Stay signed in", and until the person turns it off. It is in localStorage, so
 * signing out clears it with everything else. The key comes from that of the account, which is in
 * the same browser: the seal keeps it from the server and from who gets the copy alone.
 */

/** '0' once the person does not want it. */
const ON = 'atrium.web.copy.on'
/** Set when the computer was not there: the page then starts without the copy and says why. */
const SKIP = 'atrium.web.copy.skip'
const CHATS = 100
const DAY = 24 * 60 * 60_000
/** After this long the list says little, and somebody may have forgotten this browser. */
const KEEP = 7 * DAY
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

export const keepsCopy = (): boolean => staysSignedIn() && localStorage.getItem(ON) !== '0'

export function setKeepsCopy(on: boolean): void {
  localStorage.setItem(ON, on ? '1' : '0')
  if (!on) localStorage.removeItem(COPY)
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
    if (stored.format === FORMAT && age >= 0 && age < KEEP && stored.accounts.length) return stored
  } catch {
    // Made with another key or for another computer.
  }
  localStorage.removeItem(COPY)
  return null
}

let saveNow: () => void = () => undefined

/** Keeps the copy up to date while the page is open. */
export function followCopy(session: WebSession, host: string): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let dirty = true
  saveNow = () => {
    clearTimeout(timer)
    timer = undefined
    const s = useStore.getState()
    if (!keepsCopy()) dirty = true
    // Another tab can have gone to another computer.
    else if (dirty && s.loaded && !s.copied && chosenComputer() === host) {
      dirty = false
      writeCopy(session, host, listOf(s))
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
  const skip = sessionStorage.getItem(SKIP)
  sessionStorage.removeItem(SKIP)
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
  void serveMedia(home.tunnelFor)
  const store = useStore.getState()
  store.showCopy(copy)
  void store.connect(
    createHttpClient({ baseUrl: MEDIA_BASE, token: '', version: '' }, home.transport),
  )
  followCopy(session, host)
  reopen()
  void reach(tunnel).then((reached) => {
    if (reached) return void home.look()
    sessionStorage.setItem(SKIP, '1')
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
