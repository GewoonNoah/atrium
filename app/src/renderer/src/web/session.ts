import { clearChatPictures } from '@/lib/chatPictures'
import { fromBase64, toBase64, type Bytes } from './crypto'

/** A browser that is signed in to an Atrium account. */
export interface WebSession {
  token: string
  deviceId: string
  userId: string
  /** The name or address the person signed in with. */
  name: string
  dataKey: Bytes
}

const KEY = 'atrium.web.session'
const HOST = 'atrium.web.computer'
const ASK = 'atrium.web.choose'
const STAY = 'atrium.web.stay'
const NOTICE = 'atrium.web.notice'
const STASH = 'atrium.web.stash'
/** The chat list of last time, sealed (copy.ts). Only there when the person wants it. */
export const COPY = 'atrium.web.copy'

type Stored = Omit<WebSession, 'dataKey'> & { dataKey: string }

export function loadSession(): WebSession | null {
  try {
    const raw = JSON.parse(
      sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? 'null',
    ) as Stored | null
    const dataKey = raw && fromBase64(raw.dataKey)
    return dataKey?.length === 32 && raw?.token ? { ...raw, dataKey } : null
  } catch {
    return null
  }
}

/** `stay` keeps it after the browser closes; without it, it ends with the tab. */
export function saveSession(session: WebSession, stay: boolean): void {
  const raw = JSON.stringify({ ...session, dataKey: toBase64(session.dataKey) } satisfies Stored)
  ;(stay ? localStorage : sessionStorage).setItem(KEY, raw)
}

/** Whether the sign-in is still there after the browser was closed. */
export const staysSignedIn = (): boolean => {
  try {
    return localStorage.getItem(KEY) !== null
  } catch {
    return false
  }
}

/** Leaves nothing of the account behind in this browser: drafts and settings go as well. */
export function forgetEverything(notice?: string): void {
  localStorage.clear()
  sessionStorage.clear()
  void clearChatPictures()
  if (notice) sessionStorage.setItem(NOTICE, notice)
}

export function takeNotice(): string | null {
  const notice = sessionStorage.getItem(NOTICE)
  sessionStorage.removeItem(NOTICE)
  return notice
}

export const chosenComputer = (): string | null =>
  sessionStorage.getItem(HOST) ?? localStorage.getItem(HOST)

export function chooseComputer(id: string | null): void {
  if (id !== chosenComputer()) localStorage.removeItem(COPY) // the chats of another computer
  localStorage.removeItem(HOST)
  sessionStorage.removeItem(HOST)
  sessionStorage.removeItem(ASK)
  if (id) (localStorage.getItem(KEY) ? localStorage : sessionStorage).setItem(HOST, id)
}

/** The person wants to choose, so nothing is chosen for them until they did. */
export function askForComputer(): void {
  chooseComputer(null)
  sessionStorage.setItem(ASK, '1')
}

export const mustAsk = (): boolean => sessionStorage.getItem(ASK) !== null

/** The person wants the old chats of this computer, although its accounts moved (moved.ts). */
export function stayHere(): void {
  const id = chosenComputer()
  if (id) (localStorage.getItem(KEY) ? localStorage : sessionStorage).setItem(STAY, id)
}

export const staysHere = (): boolean => {
  const id = sessionStorage.getItem(STAY) ?? localStorage.getItem(STAY)
  return id !== null && id === chosenComputer()
}

/**
 * The app keeps its settings and drafts in localStorage. For somebody who did not ask to stay
 * signed in, these move to the storage of the tab whenever the page goes away, so nothing is
 * left when the tab is closed. Runs before the app reads its settings.
 */
export function keepStorageWithTheTab(): void {
  const restore = (): void => {
    const stash = sessionStorage.getItem(STASH)
    if (!stash) return
    sessionStorage.removeItem(STASH)
    for (const [k, v] of Object.entries(JSON.parse(stash) as Record<string, string>))
      localStorage.setItem(k, v)
  }
  try {
    // Left behind by a tab that could not clean up, such as after a crash.
    if (!sessionStorage.getItem(STASH) && !loadSession()) {
      localStorage.clear()
      void clearChatPictures()
    }
    restore()
    window.addEventListener('pagehide', () => {
      if (localStorage.getItem(KEY)) return
      if (sessionStorage.getItem(KEY))
        sessionStorage.setItem(STASH, JSON.stringify({ ...localStorage }))
      localStorage.clear()
      void clearChatPictures()
    })
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) restore()
    })
  } catch {
    // Storage is blocked: signing in says so.
  }
}
