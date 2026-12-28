import { create } from 'zustand'
import { enrollBiometrics, verifyBiometrics } from './biometrics'
import { isPane } from './page'

/**
 * The passcode of Atrium on this device. It keeps out who walks by, not somebody who can read the
 * files of this computer: the messages themselves are not encrypted with it (docs/privacy.md).
 * Only slow hashes of the passcode and the recovery code are kept, in this browser or app.
 */
const KEY = 'atrium.lock'
/** Left for the page that comes after a reload, so that this does not ask again. */
const OPEN = 'atrium.lock.open'
/** A reload takes seconds. A tab that the browser brings back tomorrow has to ask. */
const RELOAD_MS = 30_000
const ROUNDS = 600_000
export const MIN_LENGTH = 4
/** A code of 4 or 6 digits, or 0 for a passcode of any kind. */
export type Digits = 0 | 4 | 6
/** Wrong tries before you have to wait, and how long: twice as long each time. */
const FREE = 5
const WAIT_MS = 30_000
const MAX_WAIT_MS = 15 * 60_000
const LOOK_MS = 5000
/** How often the other windows hear that this one is in use. */
const TELL_MS = 10_000

/** Minutes without use before Atrium locks. 0 is only when you lock it. */
export const LOCK_AFTER = [1, 5, 15, 60, 0] as const
const DEFAULT_AFTER = 15

interface Kept {
  v: 1
  rounds: number
  passSalt: string
  pass: string
  codeSalt: string
  code: string
  after: number
  tries: number
  /** No new try before this moment. */
  until: number
  digits: Digits
  /** Which key of the device opens it too (lib/biometrics.ts), or ''. */
  bio: string
}

interface LockState {
  /** There is a passcode. */
  on: boolean
  locked: boolean
  after: number
  until: number
  digits: Digits
  /** The face or finger of the person opens it too. */
  bio: boolean
  /** Locked because Atrium just opened, so the person is there. */
  starting: boolean
}

export const useLock = create<LockState>()(() => ({
  on: false,
  locked: false,
  after: DEFAULT_AFTER,
  until: 0,
  digits: 0,
  bio: false,
  starting: false,
}))

export const isLocked = (): boolean => useLock.getState().locked

/** Somebody looks at this window. Behind the lock nobody does, although it may have the keys. */
export const inUse = (): boolean => document.hasFocus() && !isLocked()

/** How long to wait after this many wrong tries in a row. */
export const waitAfter = (tries: number): number =>
  tries < FREE ? 0 : Math.min(MAX_WAIT_MS, WAIT_MS * 2 ** (tries - FREE))

/** Without 0, O, 1 and I, which look the same on paper. 32 letters, so each byte counts evenly. */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 16

/** What brings you back in when you forgot the passcode: "ABCD-EFGH-JKLM-NPQR". */
export function newRecoveryCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH))
  const code = Array.from(bytes, (b) => LETTERS[b & 31]).join('')
  return code.replace(/(.{4})(?=.)/g, '$1-')
}

/** A recovery code the way it was made, however it was typed; null for anything else. */
export function readRecoveryCode(text: string): string | null {
  const code = text.toUpperCase().replace(/[\s-]/g, '')
  return code.length === CODE_LENGTH && [...code].every((c) => LETTERS.includes(c)) ? code : null
}

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const fromHex = (hex: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16))
const newSalt = (): string => toHex(crypto.getRandomValues(new Uint8Array(16)))

async function hash(secret: string, salt: string, rounds: number): Promise<string> {
  // The same letter can be written in two ways, depending on the keyboard.
  const bytes = new TextEncoder().encode(secret.normalize('NFKC'))
  const key = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits'])
  const params = { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(salt), iterations: rounds }
  return toHex(new Uint8Array(await crypto.subtle.deriveBits(params, key, 256)))
}

/** What is stored, or null when there is no passcode. */
export function parseKept(raw: string | null): Kept | null {
  try {
    const k = JSON.parse(raw ?? 'null') as Partial<Kept> | null
    if (k?.v !== 1) return null
    const texts = [k.passSalt, k.pass, k.codeSalt, k.code]
    if (!texts.every((t) => typeof t === 'string' && /^[0-9a-f]{32,64}$/.test(t))) return null
    if (!Number.isInteger(k.rounds) || (k.rounds as number) < 1) return null
    return {
      ...(k as Kept),
      after: (LOCK_AFTER as readonly unknown[]).includes(k.after)
        ? (k.after as number)
        : DEFAULT_AFTER,
      tries: Number.isInteger(k.tries) ? Math.max(0, k.tries as number) : 0,
      until: Number.isFinite(k.until) ? (k.until as number) : 0,
      digits: k.digits === 4 || k.digits === 6 ? k.digits : 0,
      bio: typeof k.bio === 'string' ? k.bio : '',
    }
  } catch {
    return null
  }
}

let kept: Kept | null = null
let channel: BroadcastChannel | null = null
let lastUsed = 0
let lastTold = 0

function read(): Kept | null {
  try {
    // Another window may have counted a wrong try, so what is stored goes first.
    return parseKept(localStorage.getItem(KEY)) ?? kept
  } catch {
    return kept
  }
}

function show(): void {
  useLock.setState({
    on: !!kept,
    locked: !!kept && isLocked(),
    after: kept?.after ?? DEFAULT_AFTER,
    until: kept?.until ?? 0,
    digits: kept?.digits ?? 0,
    bio: !!kept?.bio,
  })
}

function save(next: Kept | null): void {
  if (next) localStorage.setItem(KEY, JSON.stringify(next))
  else localStorage.removeItem(KEY)
  kept = next
  show()
}

export class WaitError extends Error {}

/**
 * Whether this is the passcode, or the recovery code. A wrong one counts, also when somebody
 * loads the page again while it is being checked.
 */
async function check(text: string): Promise<'pass' | 'code' | null> {
  const before = read()
  if (!before) return 'pass'
  const now = Date.now()
  // A clock that was turned back must not make anyone wait for years.
  if (before.until > now && before.until - now <= MAX_WAIT_MS) {
    kept = before
    show()
    throw new WaitError('Too many wrong tries. Wait a moment.')
  }
  const tries = before.tries + 1
  save({ ...before, tries, until: now + waitAfter(tries) })
  const code = readRecoveryCode(text)
  const found =
    (await hash(text, before.passSalt, before.rounds)) === before.pass
      ? 'pass'
      : code && (await hash(code, before.codeSalt, before.rounds)) === before.code
        ? 'code'
        : null
  if (found) save({ ...(read() ?? before), tries: 0, until: 0 })
  return found
}

/** Whether this is the passcode, without opening or changing anything. */
export const checkPasscode = async (text: string): Promise<boolean> => !!(await check(text))

/** Starts asking for a passcode on this device. The code is one from newRecoveryCode. */
export async function setPasscode(
  passcode: string,
  code: string,
  digits: Digits = 0,
): Promise<void> {
  const [passSalt, codeSalt] = [newSalt(), newSalt()]
  const [pass, recovery] = await Promise.all([
    hash(passcode, passSalt, ROUNDS),
    hash(readRecoveryCode(code) ?? code, codeSalt, ROUNDS),
  ])
  const after = kept?.after ?? DEFAULT_AFTER
  lastUsed = Date.now()
  const fresh = { after, tries: 0, until: 0, digits, bio: '' }
  save({ v: 1, rounds: ROUNDS, passSalt, pass, codeSalt, code: recovery, ...fresh })
}

/** Another passcode, with the same recovery code. False when the old one is wrong. */
export async function changePasscode(
  old: string,
  passcode: string,
  digits: Digits = 0,
): Promise<boolean> {
  if (!(await check(old))) return false
  const now = read()
  if (!now) return false
  const passSalt = newSalt()
  save({ ...now, passSalt, pass: await hash(passcode, passSalt, now.rounds), digits })
  return true
}

/** Atrium no longer asks. False when the passcode is wrong. */
export async function removePasscode(passcode: string): Promise<boolean> {
  if (!(await check(passcode))) return false
  save(null)
  return true
}

/** Opens with a face or finger from now on, or no longer. False when the device said no. */
export async function setBiometrics(on: boolean): Promise<boolean> {
  const bio = on ? await enrollBiometrics() : ''
  const now = read()
  if (bio === null || !now) return false
  save({ ...now, bio })
  return true
}

export function setLockAfter(minutes: number): void {
  const now = read()
  if (now) save({ ...now, after: minutes })
}

function close(): void {
  if (!kept || isLocked()) return
  try {
    sessionStorage.removeItem(OPEN)
  } catch {
    // Nothing was kept there then.
  }
  useLock.setState({ locked: true, starting: false })
  // What waits for the window to lose the keys, such as "looks at this chat", stops now.
  window.dispatchEvent(new Event('blur'))
}

function open(): void {
  lastUsed = Date.now()
  if (!isLocked()) return
  useLock.setState({ locked: false })
  if (document.hasFocus()) window.dispatchEvent(new Event('focus'))
}

/** Locks every window. False when there is no passcode to open it with again. */
export function lockNow(): boolean {
  if (!kept) return false
  close()
  channel?.postMessage('lock')
  return true
}

/**
 * Opens every window with the passcode. The recovery code opens it too, and takes the passcode
 * away, because the person does not know it any more.
 */
export async function unlock(text: string): Promise<'pass' | 'code' | null> {
  const found = await check(text)
  if (!found) return null
  if (found === 'code') save(null)
  open()
  channel?.postMessage('open')
  return found
}

/** Opens every window when the device knows who is there. Wrong tries before do not matter then. */
export async function unlockWithBiometrics(): Promise<boolean> {
  const bio = read()?.bio
  if (!bio || !(await verifyBiometrics(bio))) return false
  const now = read()
  if (now?.bio !== bio) return false
  save({ ...now, tries: 0, until: 0 })
  open()
  channel?.postMessage('open')
  return true
}

/** Somebody does something in Atrium. */
export function markUsed(): void {
  if (!kept || isLocked()) return
  const now = Date.now()
  // The computer slept, and this is the first thing that happens after it.
  if (idle(now)) return void lockNow()
  lastUsed = now
  if (now - lastTold < TELL_MS) return
  lastTold = now
  channel?.postMessage('used')
}

const idle = (now: number): boolean =>
  !!kept && kept.after > 0 && now - lastUsed >= kept.after * 60_000

function reopened(): boolean {
  try {
    const at = Number(sessionStorage.getItem(OPEN))
    sessionStorage.removeItem(OPEN)
    const ago = Date.now() - at
    return at > 0 && ago >= 0 && ago < RELOAD_MS
  } catch {
    return false
  }
}

/** Reads whether there is a passcode, and locks when it has to. `busy` holds it off, as in a call. */
export function startAppLock(busy: () => boolean = () => false): void {
  kept = read()
  lastUsed = Date.now()
  const locked = !!kept && (isPane || !reopened())
  useLock.setState({ locked, starting: locked })
  show()

  if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel('atrium-lock')
    channel.onmessage = ({ data }) => {
      if (data === 'lock') close()
      else if (data === 'open') open()
      else if (data === 'used') lastUsed = Date.now()
      // A new window, such as one for a chat, opens with the others.
      else if (data === 'ask' && kept && !isLocked()) channel?.postMessage('open')
    }
    if (isLocked()) channel.postMessage('ask')
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY) return
    const next = parseKept(event.newValue)
    if (next && !kept) lastUsed = Date.now()
    kept = next
    show()
  })
  window.addEventListener('pagehide', () => {
    // A pane that closes says nothing about the window, which has the same storage.
    if (!kept || isLocked() || isPane) return
    try {
      sessionStorage.setItem(OPEN, String(Date.now()))
    } catch {
      // It asks for the passcode then.
    }
  })

  const look = (): void => {
    if (!kept || isLocked()) return
    if (busy()) lastUsed = Date.now()
    else if (idle(Date.now())) lockNow()
  }
  setInterval(look, LOOK_MS)
  document.addEventListener('visibilitychange', look)
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'])
    window.addEventListener(type, markUsed, { capture: true, passive: true })
}
