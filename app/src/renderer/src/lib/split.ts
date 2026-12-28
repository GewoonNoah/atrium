import { create } from 'zustand'
import { useStore } from '@/store'
import type { AppState, View } from '@/store/types'
import { isExtra, isPane, readPlace, type Place } from './page'
import { flushDrafts } from './prefs'

/**
 * The split screen: two to four pages of Atrium beside each other in one window. Each of them is an
 * extra page (lib/page.ts) in a frame, so it has a width, a chat, a scroll place and keys of its
 * own. The page of the window lies behind them. It goes on with what happens once, such as
 * notifications and calls, and passes what it has to open on to one of the panes.
 */

export const MAX_PANES = 4
/** Narrower than this a page is of no use: then the panes lie behind each other, as tabs. */
export const MIN_PANE = 360
/** A window that opens from another one starts with a copy of its storage, so each has its own key. */
const KEY = isExtra ? `atrium.split.${paneId()}` : 'atrium.split'
/** A pane that closes stays out of sight until what it was sending is gone, but not for ever. */
const LEAVE_MS = 300
const MAX_LEAVE_MS = 15_000

export interface Pane {
  id: string
  /** What it opened with. Another value would load the frame again. */
  start: Place
  /** What it shows now. */
  place: Place
  title: string
  /** Its share of the width, compared with the others. */
  size: number
  /** Closed, but still sending something. */
  leaving?: boolean
}

/** What a pane can be asked, from the page of its window. */
export interface PaneApi {
  run(name: Forwarded, args: unknown[], first?: Partial<Pick<AppState, 'chats'>>): unknown
  focus(): void
  /** Why it cannot close now, as a text for the person; null when it can. */
  stays(): string | null
  /** Sends and saves what still waits. */
  flush(): void
  sending(): boolean
  busy(): boolean
  calling(): boolean
}

/** What a pane can ask of the page of its window: `window.parent.atriumSplit`. */
export interface SplitHost {
  join(id: string, api: PaneApi): void
  tell(id: string, place: Place, title: string): void
  focused(id: string): void
  openBeside(place: Place, from?: string): void
  close(id: string): void
  next(back?: boolean): void
  /** Somebody does something in a pane, which the page around it does not see by itself. */
  used(): void
  handsfree(): void
  reload(): void
}

declare global {
  interface Window {
    /** Only in a page that can have panes. */
    atriumSplit?: SplitHost
  }
}

interface Split {
  panes: Pane[]
  focused: string | null
}

export const useSplit = create<Split>()(() => ({ panes: [], focused: null }))

const apis = new Map<string, PaneApi>()
/** What a pane has to do as soon as it is there. */
const waiting = new Map<string, ((api: PaneApi) => void)[]>()

export const openPanes = (s: Split = useSplit.getState()): Pane[] =>
  s.panes.filter((p) => !p.leaving)

/** This window shows panes instead of a page. */
export const isSplit = (s?: Split): boolean => openPanes(s).length > 0

/** The page of the window lies over its panes for a while, such as to sign in for an AI agent. */
export const isOver = (view: View): boolean => view !== 'inbox'

export const panesBusy = (): boolean => [...apis.values()].some((api) => api.busy())
export const flushPanes = (): void => apis.forEach((api) => api.flush())
export const panesCalling = (): boolean => [...apis.values()].some((api) => api.calling())

/** What the page shows, to open the same somewhere else. */
export function placeNow(s: Pick<AppState, 'view' | 'activeKey' | 'mail'>): Place {
  if (s.view === 'inbox') return readPlace({ view: 'inbox', key: s.activeKey ?? undefined })
  return readPlace({ view: s.view, key: s.view === 'mail' ? s.mail.openId : undefined })
}

/* The main window keeps its panes for the next start. Another window does so while it is open. */
const storage = (): Storage => (isExtra ? sessionStorage : localStorage)

function save(): void {
  try {
    const panes = openPanes().map(({ place, size }) => ({ place, size }))
    if (panes.length > 1) storage().setItem(KEY, JSON.stringify(panes))
    else storage().removeItem(KEY)
  } catch {
    // The next start then has one page.
  }
}

export function readPanes(raw: string | null): { place: Place; size: number }[] {
  let list: unknown
  try {
    list = JSON.parse(raw ?? 'null')
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  const panes = (list as ({ place?: unknown; size?: unknown } | null)[])
    .slice(0, MAX_PANES)
    .map((p) => ({
      place: readPlace(p?.place),
      size: typeof p?.size === 'number' && p.size > 0 && p.size < 100 ? p.size : 1,
    }))
  return panes.length > 1 ? panes : []
}

const newPane = (place: Place, size: number): Pane => ({
  id: crypto.randomUUID(),
  start: place,
  place,
  title: '',
  size,
})

/* What the page of the window passes on, because it would do it behind the panes. */

const CHATS = [
  'openConversation',
  'openChat',
  'openMessage',
  'openReminder',
  'setTab',
  'setNetworkFilter',
  'setLabelFilter',
  'openCommunity',
  'dropFiles',
] as const
const MAIL = [
  'openMail',
  'openMailLink',
  'openMessageMail',
  'openMailPage',
  'openMailboxPage',
  'startMail',
  'resumeMail',
] as const
const PAGES = ['setView', 'openSettings', 'signIn'] as const
export type Forwarded = (typeof CHATS)[number] | (typeof MAIL)[number] | (typeof PAGES)[number]

export const isMailAction = (name: Forwarded): boolean =>
  (MAIL as readonly Forwarded[]).includes(name)

/** The pane for it: one that shows that kind of page already, and else the one in use. */
export function paneFor(name: Forwarded, s: Split = useSplit.getState()): Pane | undefined {
  const panes = openPanes(s)
  const used = panes.find((p) => p.id === s.focused) ?? panes[0]
  if ((PAGES as readonly Forwarded[]).includes(name)) return used
  const view = isMailAction(name) ? 'mail' : 'inbox'
  return used?.place.view === view ? used : (panes.find((p) => p.place.view === view) ?? used)
}

let own: Partial<Pick<AppState, Forwarded>> | null = null

function forward(name: Forwarded, args: unknown[]): unknown {
  const act = own?.[name] as ((...args: unknown[]) => unknown) | undefined
  // Accounts are added in the page of the window, over the panes.
  if (name === 'signIn' || (name === 'setView' && /^(add|move)-/.test(String(args[0]))))
    return act?.(...args)
  const pane = paneFor(name)
  if (!pane) return act?.(...args)
  if (useStore.getState().view !== 'inbox') useStore.setState({ view: 'inbox', signInTo: null })
  if (name === 'setView' && args[0] === 'inbox') return undefined
  const { chats } = useStore.getState()
  // The page of the window can know an archived chat that the pane never opened.
  const chat = name === 'openChat' ? chats[String(args[0])] : undefined
  const go = (api: PaneApi): unknown => {
    const answer = api.run(name, args, chat && { chats: { [chat.id]: chat } })
    focusPane(pane.id)
    return answer
  }
  const api = apis.get(pane.id)
  if (api) return go(api)
  waiting.set(pane.id, [...(waiting.get(pane.id) ?? []), go])
  return undefined
}

function passOn(on: boolean): void {
  if (on === (own !== null)) return
  if (on) {
    const s = useStore.getState()
    const names: readonly Forwarded[] = [...CHATS, ...MAIL, ...PAGES]
    own = Object.fromEntries(names.map((name) => [name, s[name]])) as Partial<AppState>
    useStore.setState(
      Object.fromEntries(
        names.map((name) => [name, (...args: unknown[]) => forward(name, args)]),
      ) as Partial<AppState>,
    )
  } else {
    useStore.setState(own as Partial<AppState>)
    own = null
  }
}

/** Opens a place in this page itself. */
export function goTo(place: Place): void {
  const { view, key } = readPlace(place)
  const s = useStore.getState()
  if (view === 'mail') {
    s.openMail()
    if (key) s.openMessageMail(key)
  } else {
    s.setView(view)
    if (key) s.openConversation(key)
  }
}

/** The page of the window goes behind the panes: nothing is open there, so nothing gets read. */
function goBehind(): void {
  const s = useStore.getState()
  if (s.mail.composing) s.closeComposer()
  s.closeConversation()
  useStore.setState((now) => ({
    view: 'inbox',
    side: null,
    selection: null,
    selected: [],
    lightbox: null,
    paletteOpen: false,
    dialog: null,
    mail: { ...now.mail, openId: null, beside: false },
  }))
  s.flushHeld()
  flushDrafts()
  passOn(true)
}

/** Files or a recording that are not sent yet are only on the screen. */
export const UNSENT = 'Send or remove what is in the message field first.'
export const hasUnsent = (): boolean => !!document.querySelector('[data-unsent]')

const tellError = (text: string): void => useStore.getState().showToast(text, { tone: 'error' })

function openBeside(place: Place, from?: string): void {
  const s = useSplit.getState()
  const panes = openPanes(s)
  if (panes.length >= MAX_PANES) return tellError('Four pages is the most in one window.')
  if (panes.length === 0) {
    if (hasUnsent()) return tellError(UNSENT)
    const here = newPane(placeNow(useStore.getState()), 1)
    const beside = newPane(readPlace(place), 1)
    goBehind()
    useSplit.setState({ panes: [...s.panes, here, beside], focused: beside.id })
  } else {
    const at = panes.find((p) => p.id === (from ?? s.focused)) ?? panes[0]
    const size = (at?.size ?? 1) / 2
    const beside = newPane(readPlace(place), size)
    useSplit.setState({
      panes: s.panes.flatMap((p) => (p === at ? [{ ...p, size }, beside] : [p])),
      focused: beside.id,
    })
  }
  save()
}

/** False when it cannot close now; the person hears why. */
export function closePane(id: string): boolean {
  const s = useSplit.getState()
  const panes = openPanes(s)
  const pane = panes.find((p) => p.id === id)
  if (!pane) return false
  const rest = panes.filter((p) => p !== pane)
  // With one page left the window shows that itself, so both frames go.
  const going = rest.length > 1 ? [pane] : panes
  const why = going.map((p) => apis.get(p.id)?.stays() ?? null).find((text) => text !== null)
  if (why) {
    tellError(why)
    return false
  }
  for (const p of going) apis.get(p.id)?.flush()
  const near = rest[Math.max(0, panes.indexOf(pane) - 1)]
  useSplit.setState({
    panes: s.panes.map((p) =>
      going.includes(p)
        ? { ...p, leaving: true }
        : p === near
          ? { ...p, size: p.size + pane.size }
          : p,
    ),
    focused: rest.length > 1 ? (near?.id ?? null) : null,
  })
  for (const p of going) void remove(p.id)
  if (rest.length > 1) focusPane(near?.id ?? '')
  else {
    passOn(false)
    if (rest[0]) goTo(rest[0].place)
  }
  save()
  return true
}

async function remove(id: string): Promise<void> {
  const until = Date.now() + MAX_LEAVE_MS
  do await new Promise((done) => setTimeout(done, LEAVE_MS))
  while (apis.get(id)?.sending() && Date.now() < until)
  apis.delete(id)
  waiting.delete(id)
  useSplit.setState((s) => ({ panes: s.panes.filter((p) => p.id !== id) }))
}

export function focusPane(id: string): void {
  if (!openPanes().some((p) => p.id === id)) return
  useSplit.setState({ focused: id })
  apis.get(id)?.focus()
}

function next(back = false): void {
  const { focused } = useSplit.getState()
  const panes = openPanes()
  const at = panes.findIndex((p) => p.id === focused)
  const to = panes[(at + (back ? -1 : 1) + panes.length) % panes.length]
  if (to) focusPane(to.id)
}

/** Moves the border after pane `id`, by a part of the width of the window. */
export function moveBorder(id: string, by: number, least: number): void {
  useSplit.setState((s) => ({ panes: resized(s.panes, id, by, least) }))
}
export const saveBorders = save

export function evenPanes(): void {
  useSplit.setState((s) => ({ panes: s.panes.map((p) => ({ ...p, size: 1 })) }))
  save()
}

/** `by` and `least` are parts of the whole width: 0.5 is half of the window. */
export function resized(panes: Pane[], id: string, by: number, least: number): Pane[] {
  const open = panes.filter((p) => !p.leaving)
  const at = open.findIndex((p) => p.id === id)
  const [left, right] = [open[at], open[at + 1]]
  if (!left || !right) return panes
  const total = open.reduce((sum, p) => sum + p.size, 0)
  const both = left.size + right.size
  const min = Math.min(least * total, both / 2)
  const size = Math.min(both - min, Math.max(min, left.size + by * total))
  return panes.map((p) =>
    p === left ? { ...p, size } : p === right ? { ...p, size: both - size } : p,
  )
}

/** In a page that can have panes, before the app draws. `more` is what needs the rest of the app. */
export function startSplit(more: Pick<SplitHost, 'handsfree' | 'reload'>): void {
  window.atriumSplit = {
    ...more,
    openBeside,
    close: (id) => void closePane(id),
    next,
    used: () => void window.dispatchEvent(new Event('pointermove')),
    join(id, api) {
      apis.set(id, api)
      for (const run of waiting.get(id) ?? []) run(api)
      waiting.delete(id)
      if (useSplit.getState().focused === id && document.hasFocus()) api.focus()
    },
    tell(id, place, title) {
      const { panes } = useSplit.getState()
      const was = panes.find((p) => p.id === id)
      if (!was || (was.title === title && JSON.stringify(was.place) === JSON.stringify(place)))
        return
      useSplit.setState({ panes: panes.map((p) => (p === was ? { ...p, place, title } : p)) })
      save()
    },
    focused(id) {
      if (openPanes().some((p) => p.id === id)) useSplit.setState({ focused: id })
    },
  }
  let kept: ReturnType<typeof readPanes> = []
  try {
    kept = readPanes(storage().getItem(KEY))
  } catch {
    // Without storage there is nothing to go back to.
  }
  if (kept.length === 0) return
  const panes = kept.map((p) => newPane(p.place, p.size))
  useSplit.setState({ panes, focused: panes[0]?.id ?? null })
  passOn(true)
}

/** The page that has the panes: this one, or the one around this pane. */
export const splitHost = (): SplitHost | undefined => (isPane ? window.parent : window).atriumSplit

/** The id of this extra page. */
export function paneId(): string {
  return new URLSearchParams(location.search).get('beside') ?? ''
}
