import { getClient } from '@/api/session'
import { uiLanguage } from '@/lib/i18n'
import { useStore } from '@/store'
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

const isApple = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  // An iPad says that it is a Mac.
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)

const isInstalled = (): boolean => matchMedia('(display-mode: standalone)').matches

export function pushSupport(): PushSupport {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return isApple() && !isInstalled() ? 'install' : 'none'
  if (!staysSignedIn()) return 'stay'
  return Notification.permission === 'denied' ? 'blocked' : 'ok'
}

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker?.getRegistration()
  return (await registration?.pushManager?.getSubscription()) ?? null
}

/** How it is now: whether this Atrium sends to this browser, and with the text or without. */
export async function pushState(): Promise<{ on: boolean; preview: boolean }> {
  const sub = await subscription()
  if (!sub) return { on: false, preview: true }
  const state = await getClient().pushDevice(sub.endpoint)
  return state.on ? state : { on: false, preview: true }
}

const bytesOf = (base64url: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array): boolean => {
  const x = new Uint8Array(a ?? new ArrayBuffer(0))
  return x.length === b.length && x.every((v, i) => v === b[i])
}

/** Turns it on, or changes it. Has to follow a click: the browser asks the person. */
export async function pushOn(preview: boolean): Promise<void> {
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
  await tell(sub, session.deviceId, preview)
}

const tell = (sub: PushSubscription, session: string, preview: boolean): Promise<void> =>
  getClient().setPushDevice({ ...sub.toJSON(), session, preview, lang: uiLanguage })

/** After another language was chosen: Atrium writes "New message" while this page is closed. */
async function followLanguage(): Promise<void> {
  const session = loadSession()
  const sub = await subscription()
  if (!session || !sub) return
  const { on, preview, lang } = await getClient().pushDevice(sub.endpoint)
  // An older Atrium knows no languages and tells none.
  if (on && lang !== undefined && (lang || 'en') !== uiLanguage)
    await tell(sub, session.deviceId, preview)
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

/** Opens the chat of a notification that was pressed, also one that started this page. */
export function followNotifications(): () => void {
  followLanguage().catch(() => undefined) // the next start tries again
  const open = (chat: unknown): void => {
    if (typeof chat === 'string' && chat) useStore.getState().openChat(chat)
  }
  const wanted = /^#chat=(.+)$/.exec(location.hash)?.[1]
  if (wanted) {
    history.replaceState(history.state, '', location.pathname)
    openWhenLoaded(decodeURIComponent(wanted), open)
  }
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  const onMessage = (e: MessageEvent<{ type?: string; chat?: unknown }>): void => {
    if (e.data?.type === 'open-chat') open(e.data.chat)
  }
  workers?.addEventListener('message', onMessage)
  return () => workers?.removeEventListener('message', onMessage)
}

/** The chats come in after the page: this waits until the one that is wanted is there. */
function openWhenLoaded(chat: string, open: (chat: string) => void): void {
  if (useStore.getState().chats[chat]) return open(chat)
  const stop = useStore.subscribe((s) => {
    if (!s.chats[chat]) return
    stop()
    clearTimeout(timer)
    open(chat)
  })
  const timer = setTimeout(stop, 60_000)
}
