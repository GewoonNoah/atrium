import { ownZone } from '@/api/calendar'
import { getClient } from '@/api/session'
import { calendarLookOf } from '@/lib/calendarLook'
import { uiLanguage } from '@/lib/i18n'
import { atriumInUse } from '@/lib/front'
import { keepLogos } from '@/lib/noticeIcon'
import { isEventLink, openEventLink } from '@/lib/openEventLink'
import { openNotifiedChat, whenThere } from '@/lib/openNotified'
import { onAskEventPush, onShown } from '@/lib/shown'
import { useStore } from '@/store'
import { isAppleTouch } from './installed'
import { loadSession, staysSignedIn } from './session'

// Notifications while Atrium is not open. The browser makes an address and a key, and the person's
// own Atrium sends sealed messages there (core/internal/push); sw.js shows them.

/** What this browser can do, and why not when it cannot. */
export type PushSupport =
  | 'ok'
  /** An iPhone or iPad only gives notifications to an app on the home screen. */
  | 'install'
  /** The sign-in ends with the tab, so there is nobody to notify after it. */
  | 'stay'
  | 'blocked'
  | 'none'

const isInstalled = (): boolean => matchMedia('(display-mode: standalone)').matches

export function pushSupport(): PushSupport {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return isAppleTouch() && !isInstalled() ? 'install' : 'none'
  if (!staysSignedIn()) return 'stay'
  return Notification.permission === 'denied' ? 'blocked' : 'ok'
}

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker?.getRegistration()
  return (await registration?.pushManager?.getSubscription()) ?? null
}

export interface PushState {
  on: boolean
  /** With the text of the message. */
  preview: boolean
  /** Also for new mail. null when the Atrium that sends them has no mail. */
  mail: boolean | null
  /** Also before an event. null when the Atrium that sends them has no calendars. */
  events: boolean | null
}

/** What somebody can choose. An older page that moved here says nothing about events. */
export type PushWish = Pick<PushState, 'preview' | 'mail'> & Partial<Pick<PushState, 'events'>>

/** How it is now: whether this Atrium sends to this browser, and what. */
export async function pushState(): Promise<PushState> {
  const sub = await subscription()
  // Without an address of this browser it still tells whether it has mail.
  const state = await getClient().pushDevice(sub?.endpoint ?? '')
  const able = state.has_mail === true
  const has = state.has_events === true
  if (!sub || !state.on)
    return { on: false, preview: true, mail: able || null, events: has || null }
  return {
    on: true,
    preview: state.preview,
    mail: able ? state.mail === true : null,
    events: has ? state.events === true : null,
  }
}

const bytesOf = (base64url: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array): boolean => {
  const x = new Uint8Array(a ?? new ArrayBuffer(0))
  return x.length === b.length && x.every((v, i) => v === b[i])
}

/** Turns it on, or changes it. Has to follow a click: the browser asks the person. */
export async function pushOn(want: PushWish): Promise<void> {
  const session = loadSession()
  if (!session) throw new Error('Sign in again first')
  if ((await Notification.requestPermission()) !== 'granted')
    throw new Error('The browser does not allow notifications for Atrium')
  const key = bytesOf(await getClient().pushKey())
  const { pushManager } = await navigator.serviceWorker.ready
  let sub = await pushManager.getSubscription()
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    // Made for another computer. An address belongs to one of them.
    await sub.unsubscribe()
    sub = null
  }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  await tell(sub, session.deviceId, want)
}

const tell = (
  sub: PushSubscription,
  session: string,
  { preview, mail, events }: PushWish,
): Promise<void> =>
  getClient().setPushDevice({
    ...sub.toJSON(),
    session,
    preview,
    mail: mail === true,
    lang: uiLanguage,
    reads: true,
    events: events === true,
    before: before(),
    zone: ownZone(),
  })

/** How many minutes before an event somebody wants to hear of it. */
const before = (): number => calendarLookOf(useStore.getState().prefs).alert

/**
 * After another language was chosen: Atrium writes "New message" while this page is closed. The same goes
 * for the time before an event, and for the time zone of who travels. Also when
 * notifications were turned on before this page knew how to take them away.
 */
async function followChanges(): Promise<void> {
  const session = loadSession()
  const sub = await subscription()
  if (!session || !sub) return
  const state = await getClient().pushDevice(sub.endpoint)
  const { on, preview, lang, reads, mail = false, events = false } = state
  // An older Atrium knows no languages and tells none.
  const other = lang !== undefined && (lang || 'en') !== uiLanguage
  const moved = events && (state.before !== before() || state.zone !== ownZone())
  if (on && (other || moved || reads === false))
    await tell(sub, session.deviceId, { preview, mail, events })
}

/** Turns it off here, and says so to the computer when that can be reached. */
export async function pushOff(): Promise<void> {
  try {
    const sub = await subscription()
    if (!sub) return
    // The address stops working first: then nothing comes any more, whatever happens after it.
    await sub.unsubscribe()
    await Promise.race([
      getClient().removePushDevice(sub.endpoint),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ])
  } catch {
    // The computer cannot be reached. It forgets the address when it next tries to use it.
  }
}

export async function testPush(): Promise<void> {
  const sub = await subscription()
  if (sub) await getClient().testPush(sub.endpoint)
}

/** Atrium waits a few seconds before it sends a push message (core/internal/push/shown.go). */
async function tellShown(ids: string[]): Promise<void> {
  const sub = await subscription()
  if (sub) await getClient().pushShown(sub.endpoint, ids)
}

/** Opens the chat or mail of a notification that was pressed, also one that started this page. */
export function followNotifications(): () => void {
  followChanges().catch(() => undefined) // the next start tries again
  const stopFollowing = useStore.subscribe((s, old) => {
    if (s.prefs.calendarAlert !== old.prefs.calendarAlert) followChanges().catch(() => undefined)
  })
  onAskEventPush(async () => (await pushState()).events === true)
  keepLogos().catch(() => undefined)
  // An older Atrium does not know this. Then sw.js asks below.
  onShown((ids) => void tellShown(ids).catch(() => undefined))
  const open = (chat: unknown): void => {
    if (typeof chat === 'string' && chat) openNotifiedChat(chat)
  }
  const openMail = (link: unknown): void => {
    if (typeof link === 'string' && /^mail(box)?:./.test(link))
      useStore.getState().openMailLink(link)
  }
  const [, kind, wanted] = /^#(chat|open)=(.+)$/.exec(location.hash) ?? []
  if (wanted) {
    history.replaceState(history.state, '', location.pathname)
    const id = decodeURIComponent(wanted)
    if (kind === 'chat') open(id)
    else if (isEventLink(id))
      whenThere(
        (s) => s.loaded && !s.copied,
        () => void openEventLink(id),
      )
    else
      whenThere(
        (s) => s.mail.loaded && s.mail.boxes.length > 0,
        () => openMail(id),
      )
  }
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  const onMessage = (
    e: MessageEvent<{ type?: string; chat?: unknown; mail?: unknown; event?: unknown }>,
  ): void => {
    if (e.data?.type === 'in-use')
      e.ports[0]?.postMessage(atriumInUse() && useStore.getState().streamOpen)
    if (e.data?.type === 'open-chat') open(e.data.chat)
    if (e.data?.type === 'open-mail') openMail(e.data.mail)
    if (e.data?.type === 'open-event' && typeof e.data.event === 'string')
      void openEventLink(e.data.event)
  }
  workers?.addEventListener('message', onMessage)
  return () => {
    onShown(undefined)
    onAskEventPush(undefined)
    stopFollowing()
    workers?.removeEventListener('message', onMessage)
  }
}
