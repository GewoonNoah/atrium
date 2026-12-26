import { x25519 } from '@noble/curves/ed25519.js'
import { keptMail, putMailPages } from '@/lib/mailFiles'
import { useStore } from '@/store'
import { authInfo } from './account'
import {
  fromBase64,
  openMove,
  random,
  sealMove,
  text,
  toBase64Url,
  utf8,
  type Bytes,
} from './crypto'
import { pushState, type PushState } from './push'
import {
  clearLocal,
  dropCopy,
  forgetEverything,
  loadSession,
  MOVED,
  saveSession,
  signedInAt,
  staysSignedIn,
  storedHere,
  storeHere,
  type StoredHere,
  type WebSession,
} from './session'

/**
 * Takes a browser along to another address of the same server, with one click. A browser keeps
 * what it knows for each address apart, so the two pages have to hand it over:
 *
 *   old  #move-ask   the person clicked; asks the new address for a key
 *   new  #move-key   makes one that only this tab knows, and gives its public half
 *   old  #move-take  seals the sign-in, the settings and the drafts for that key
 *   new  #move-done  opens and stores them
 *   old  /           forgets everything, and from now on leads to the new address
 *
 * It goes through the part of the address after the #, which no server gets to see and which is
 * sealed for when it stays in the history. Each page only goes on with a move that its own tab
 * started, and only to the address that the server names. So a link from somebody else can neither
 * get a sign-in nor bring one.
 */
const PENDING = 'atrium.web.moving'
const ARRIVED = 'atrium.web.arrived'
/** Firefox takes 1 MB for an address, the other browsers more. */
const MOST = 900_000
/** Time for what was held back to be stored, as in lib/webUpdate.ts. */
const STORE_MS = 800
/** The server takes a new passkey until 15 minutes after signing in. */
const PASSKEY_MS = 13 * 60_000

type Push = Pick<PushState, 'preview' | 'mail'>
interface Pending {
  id: string
  /** On the new address: the private half of the key. */
  key?: string
  /** On the old one: the notifications that were on. */
  push?: Push | null
  /** On the old one: it has been given away, so it may go when the other side has it. */
  sent?: boolean
}
interface Load {
  here: StoredHere
  session: Omit<WebSession, 'dataKey'> & { dataKey: string }
  pages: Record<string, string>
  stay: boolean
  signedIn: number
  push: Push | null
}

function pending(id: string | undefined): Pending | null {
  const p = JSON.parse(sessionStorage.getItem(PENDING) ?? 'null') as Pending | null
  return p && id && p.id === id ? p : null
}
const keep = (p: Pending): void => sessionStorage.setItem(PENDING, JSON.stringify(p))
const fromUrl = (s: string): Bytes => fromBase64(s.replaceAll('-', '+').replaceAll('_', '/'))
const go = (origin: string, step = '', ...parts: string[]): void =>
  location.replace(`${origin}/${step && `#move-${step}=${parts.join('.')}`}`)

/** The address to move to, when this is the old one. */
export async function newAddress(): Promise<string | null> {
  const { moved } = await authInfo()
  return moved?.from === location.origin ? moved.to : null
}

const pushNow = (): Promise<Push | null> =>
  Promise.race([
    pushState().then(
      ({ on, preview, mail }) => (on ? { preview, mail } : null),
      () => null,
    ),
    new Promise<null>((done) => setTimeout(() => done(null), 3000)),
  ])

/** The one click. */
export async function startMove(): Promise<void> {
  const to = await newAddress()
  if (!to) throw new Error('This server has no new address')
  const push = await pushNow()
  window.dispatchEvent(new Event('beforeunload')) // drafts are stored now
  await new Promise((done) => setTimeout(done, STORE_MS))
  if (
    useStore.getState().mail.drafts.some((d) => d.files.length > 0) ||
    (await keptMail()).files > 0
  )
    throw new Error('A mail you are writing has files. Send it or save it as a draft first.')
  if ((await pack(push)).length > MOST)
    throw new Error('Your drafts are too large to take along. Send or remove a few first.')
  const id = toBase64Url(random(16))
  keep({ id, push })
  go(to, 'ask', id)
}

async function pack(push: Push | null): Promise<string> {
  const session = loadSession()
  if (!session) throw new Error('Sign in again first')
  const load: Load = {
    here: storedHere(),
    session: { ...session, dataKey: toBase64Url(session.dataKey) },
    pages: (await keptMail()).pages,
    stay: staysSignedIn(),
    signedIn: signedInAt(),
    push,
  }
  return JSON.stringify(load)
}

function unpack(load: Load): void {
  const dataKey = fromUrl(load.session.dataKey)
  if (!load.session.token || dataKey.length !== 32) throw new Error('Not a sign-in')
  clearLocal()
  dropCopy()
  storeHere(load.here)
  saveSession({ ...load.session, dataKey }, load.stay, load.signedIn)
}

/**
 * Does the next step when the address of the page asks for one. True when the tab leaves for the
 * other address; otherwise the app starts here.
 */
export async function goOnMoving(): Promise<boolean> {
  const [, step, id, sealed] = /^#move-(\w+)=([\w-]+)(?:\.([\w-]+))?$/.exec(location.hash) ?? []
  // Out of the address at once, so that loading the page again does not do it twice.
  history.replaceState(null, '', location.pathname)
  if (!step || !id) return false
  try {
    const { moved } = await authInfo()
    if (moved?.to === location.origin) {
      if (loadSession()) return false // somebody is signed in here already: that stays
      if (step === 'ask') {
        const key = random(32)
        keep({ id, key: toBase64Url(key) })
        go(moved.from, 'key', id, toBase64Url(x25519.getPublicKey(key)))
        return true
      }
      const p = pending(id)
      if (step !== 'take' || !p?.key || !sealed) return false
      sessionStorage.removeItem(PENDING)
      const load = JSON.parse(text(openMove(fromUrl(p.key), id, fromUrl(sealed)))) as Load
      unpack(load)
      await putMailPages(load.pages)
      sessionStorage.setItem(ARRIVED, JSON.stringify({ push: load.push }))
      go(moved.from, 'done', id)
      return true
    }
    if (moved?.from !== location.origin) return false
    const p = pending(id)
    if (step === 'key' && p && !p.sent && sealed) {
      const load = await pack(p.push ?? null)
      keep({ ...p, sent: true })
      go(moved.to, 'take', id, toBase64Url(sealMove(fromUrl(sealed), id, utf8(load))))
      return true
    }
    if (step === 'done' && p?.sent) {
      await leave()
      localStorage.setItem(MOVED, moved.to)
      go(moved.to)
      return true
    }
  } catch {
    // Nothing is lost: the old address only forgets what the new one has stored.
    sessionStorage.removeItem(PENDING)
  }
  return false
}

/** The old address keeps nothing, and no longer gets the notifications. */
async function leave(): Promise<void> {
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
  const sub = await registration?.pushManager?.getSubscription().catch(() => null)
  await sub?.unsubscribe().catch(() => false)
  await Promise.race([forgetEverything(), new Promise((done) => setTimeout(done, 2000))])
}

export interface Arrival {
  /** What was on at the old address. A browser wants a new yes for it here. */
  push: Push | null
}

/** Once, right after a move. */
export function takeArrival(): Arrival | null {
  const raw = sessionStorage.getItem(ARRIVED)
  sessionStorage.removeItem(ARRIVED)
  return JSON.parse(raw ?? 'null') as Arrival | null
}

/** A passkey belongs to one address. Right after signing in there can still be one for this one. */
export const canOfferPasskey = (): boolean =>
  sessionStorage.getItem(ARRIVED) !== null && Date.now() - signedInAt() < PASSKEY_MS
