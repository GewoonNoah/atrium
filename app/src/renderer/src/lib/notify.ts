import type { NotifyPayload } from '@shared/ipc'
import { getClient } from '@/api/session'
import { isLocked } from './appLock'
import { dropNotice } from './notices'
import { noticeIcon, noticePhoto, type Face } from './noticeIcon'

/** The last one of each chat, so that one that waited for its photo does not replace a newer one. */
const latest = new Map<string, number>()
let count = 0

/**
 * A notification of the computer. While Atrium is locked it does not say who or what it is about:
 * the notification is on the screen that the lock is there for.
 */
export function notify(
  payload: Omit<NotifyPayload, 'icon' | 'photo'>,
  whenLocked = 'Unlock to see what is new',
  face?: Face,
  /** The address of a photo that somebody sent. */
  sent?: string,
): void {
  const { chatId } = payload
  const tag = payload.tag ?? chatId
  const show = (icon?: string, photo?: string): void =>
    window.atrium?.notify(
      isLocked()
        ? { title: 'Atrium', body: whenLocked, chatId, ...(payload.tag && { tag }) }
        : { ...payload, ...(icon && { icon }), ...(photo && { photo }) },
    )
  const mine = (count += 1)
  latest.set(tag, mine)
  if (!window.atrium || !face || isLocked()) return show()
  const src = face.url && getClient().mediaUrl(face.url, 64)
  void Promise.all([
    noticeIcon(face, src),
    sent ? noticePhoto(getClient().mediaUrl(sent, 1024)) : undefined,
  ]).then(([icon, photo]) => {
    if (latest.get(tag) === mine) show(icon, photo)
  })
}

/**
 * Takes away what this browser still shows of chats that were read while no page was open. Not all
 * browsers can be told that at the time (core/internal/push/read.go).
 */
export async function clearRead(isRead: (chat: string) => boolean): Promise<void> {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  const registration = await workers?.getRegistration()
  for (const note of (await registration?.getNotifications?.()) ?? []) {
    const { chat, loose } = (note.data ?? {}) as { chat?: string; loose?: boolean }
    if (chat && !loose && isRead(chat)) note.close()
  }
}

/** Takes the notification of a chat away, on this computer or in this browser. */
export function clearNotification(tag: string): void {
  latest.delete(tag)
  dropNotice(tag)
  if (window.atrium) return window.atrium.clearNotification?.(tag)
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  void workers
    ?.getRegistration()
    .then((r) => r?.getNotifications({ tag }))
    .then((list) => list?.forEach((n) => n.close()))
    .catch(() => undefined)
}
