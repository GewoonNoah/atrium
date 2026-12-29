import { isLocked } from './appLock'
import { addNotice, type Notice } from './notices'
import { isPane } from './page'

/**
 * Whether somebody is busy in Atrium, and in which window. Then new messages show in Atrium itself,
 * and otherwise as a notification of the computer or phone. A window can have the keys while its
 * person works with the mouse on another screen, so the focus alone does not tell.
 */

const CHANNEL = 'atrium-front'
/** Reading takes no hands, but after this long without a move somebody has probably walked away. */
const READS_MS = 2 * 60_000
/** Somebody types while the mouse lies on another screen. */
const TYPES_MS = 30_000
/** The mouse goes over a window that does not have the keys. */
const PASSES_MS = 10_000
/** How often another window tells that it is still used. */
const REPEAT_MS = 2000
/** How often to ask where the mouse is while it is not on the page itself. */
const MOUSE_MS = 2000

/** What is known of a window. */
export interface Look {
  visible: boolean
  focused: boolean
  /** The mouse is on it. A touch screen has only one place to be. */
  inside: boolean
  /** When a key was pressed, or the window got the keys. */
  typed: number
  /** When the mouse or a finger last did something here. */
  moved: number
  /**
   * The mouse is on a part of the window that this page hears nothing of: the page of a web mailbox,
   * or the title bar. Only the app can tell.
   */
  beside: boolean
}

export function isBusy(look: Look, now: number): boolean {
  if (!look.visible) return false
  if (look.beside) return true
  if (!look.focused) return look.inside && now - look.moved < PASSES_MS
  if (look.inside) return now - Math.max(look.typed, look.moved) < READS_MS
  return now - look.typed < TYPES_MS
}

/** The window somebody is busy in. */
export interface Place {
  /** null is this one. */
  id: string | null
  /** The conversations that are open there, and "mail" for the mail page. */
  open: readonly string[]
}

type Told = { id: string; look: Look; open: string[] } | { id: string; gone: true }
type Said = Told | { to: string; notice: Notice }

/** The panes of a split screen are one window with the page around them, so they share this. */
interface Front {
  inside: boolean
  typed: number
  moved: number
  beside: boolean
  pages: Set<() => string | null>
  changed: Set<() => void>
  /** Finds out where the mouse went. */
  ask?: () => void
}

declare global {
  interface Window {
    atriumFront?: Front
  }
}

const host = (): Window => (isPane ? window.parent : window)

const front = (): Front =>
  (host().atriumFront ??= {
    inside: typeof matchMedia === 'function' && matchMedia('(hover: none)').matches,
    typed: 0,
    moved: 0,
    beside: false,
    pages: new Set(),
    changed: new Set(),
  })

function look(): Look {
  const { document } = host()
  const { inside, typed, moved, beside } = front()
  const visible = document.visibilityState !== 'hidden'
  return { visible, focused: document.hasFocus(), inside, typed, moved, beside }
}

const opened = (): string[] => [...front().pages].map((open) => open()).filter((k) => k !== null)

/** The other windows, for the main page. */
const others = new Map<string, { look: Look; open: string[] }>()
let channel: BroadcastChannel | undefined

/** Whether somebody is busy in this window. Behind the lock nobody is. */
export const busyHere = (): boolean => !isLocked() && isBusy(look(), Date.now())

export function busyPlace(): Place | null {
  if (isLocked()) return null
  if (busyHere()) return { id: null, open: opened() }
  for (const [id, other] of others)
    if (isBusy(other.look, Date.now())) return { id, open: other.open }
  return null
}

/** Whether somebody is busy in Atrium, in this window or another one. */
export const atriumInUse = (): boolean => busyPlace() !== null

/** Shows a notification in the window that somebody is busy in. */
export function showNotice(place: Place, notice: Notice): void {
  if (place.id === null) addNotice(notice)
  else channel?.postMessage({ to: place.id, notice } satisfies Said)
}

/** Tells when somebody comes back to this window or goes on in it. */
export function whenBusy(run: () => void): () => void {
  const { changed } = front()
  changed.add(run)
  return () => void changed.delete(run)
}

/** Follows what happens in this page. `open` is what it shows, see Place. */
export function followFront(main: boolean, open: () => string | null): void {
  const state = front()
  state.pages.add(open)
  const happened = (what: Partial<Front>): void => {
    const was = busyHere()
    Object.assign(state, what)
    if (!was && busyHere()) for (const run of state.changed) run()
  }
  const typed = (): void => happened({ typed: Date.now() })
  const moved = (): void => happened({ moved: Date.now(), inside: true, beside: false })
  let at = ''
  window.addEventListener('focus', typed)
  window.addEventListener('keydown', typed, true)
  window.addEventListener('pointerdown', moved, true)
  window.addEventListener('wheel', moved, { capture: true, passive: true })
  window.addEventListener(
    'pointermove',
    ({ screenX, screenY }) => {
      // The browser also sends one when the page moves below a mouse that lies still.
      const now = `${screenX},${screenY}`
      if (now === at) return
      at = now
      moved()
    },
    { capture: true, passive: true },
  )
  document.documentElement.addEventListener('pointerleave', (e) => {
    at = ''
    if (e.pointerType !== 'mouse') return
    happened({ inside: false })
    state.ask?.()
  })
  if (document.hasFocus()) typed()
  if (isPane) {
    window.addEventListener('pagehide', () => state.pages.delete(open))
    return
  }
  state.ask = askForMouse(state, happened)
  if (typeof BroadcastChannel === 'function') talk(main, state)
}

/** Asks the app where the mouse is, until it is on the page again or the window is left. */
function askForMouse(state: Front, happened: (what: Partial<Front>) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = (ms: number): void => {
    clearTimeout(timer)
    timer = setTimeout(() => void ask(), ms)
  }
  const ask = async (): Promise<void> => {
    const bridge = window.atrium
    if (!bridge?.mouseHere) return
    const [inFront, here] = await Promise.all([bridge.inFront(), bridge.mouseHere()]).catch(() => [
      false,
      false,
    ])
    const beside = !!here && !state.inside
    if (beside !== state.beside) happened({ beside })
    if (inFront && !state.inside) later(MOUSE_MS)
  }
  // The keys arrive in the page of a mailbox a moment after they left here.
  const soon = (): void => later(80)
  window.addEventListener('blur', soon)
  window.addEventListener('focus', soon)
  return soon
}

/** Every window tells the main page how it is used, and hears what to show. */
function talk(main: boolean, state: Front): void {
  const line = new BroadcastChannel(CHANNEL)
  channel = line
  if (main) {
    line.onmessage = ({ data }: MessageEvent<Said>) => {
      if ('to' in data) return
      if ('gone' in data) others.delete(data.id)
      else others.set(data.id, { look: data.look, open: data.open })
    }
    return
  }
  const id = crypto.randomUUID()
  line.onmessage = ({ data }: MessageEvent<Said>) => {
    if ('to' in data && data.to === id && !isLocked()) addNotice(data.notice)
  }
  let last = ''
  const tell = (): void => {
    const now = look()
    const data = { id, look: now, open: opened() }
    const text = JSON.stringify(data)
    if (text === last) return
    last = text
    line.postMessage(data satisfies Said)
  }
  const soon = (): void => void setTimeout(tell, 50)
  tell()
  setInterval(tell, REPEAT_MS)
  state.changed.add(tell)
  window.addEventListener('focus', tell)
  window.addEventListener('blur', soon)
  document.addEventListener('visibilitychange', tell)
  document.documentElement.addEventListener('pointerleave', soon)
  window.addEventListener('pagehide', () => line.postMessage({ id, gone: true } satisfies Said))
}
