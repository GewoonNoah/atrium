import type { Mailbox } from '@/api/mail'
import { getClient } from '@/api/session'
import { clearNotification } from './notify'

/** What a notification of mail is about, to know when all of that was read. */
export interface MailNotice {
  /** The messages that were unread. Empty when only the count of a mailbox is known. */
  ids: readonly string[]
  /** That mailbox, and how many were unread before the new ones. */
  box?: string
  before?: number
}

/** As many as stay clickable (src/main/notifications.ts). */
const KEPT = 100
/** What the core takes at once. */
const MAX_IDS = 500

/** Those of this computer, by tag and oldest first. A browser remembers its own. */
const told = new Map<string, MailNotice>()

/** Remembers a notification, in the place of the one before with this tag. */
export function toldMail(tag: string, notice: MailNotice): void {
  told.delete(tag)
  // A rule can also tell of mail that it marked as read: that one stays.
  if (!notice.ids.length && !notice.box) return
  told.set(tag, notice)
  const [oldest] = told.keys()
  if (told.size > KEPT && oldest !== undefined) told.delete(oldest)
}

/** Whether there can be one to take away. What a browser shows takes a moment to find out. */
export const mayShowMail = (): boolean => !window.atrium || told.size > 0

const registration = (): Promise<ServiceWorkerRegistration | undefined> =>
  (navigator.serviceWorker as ServiceWorkerContainer | undefined)?.getRegistration() ??
  Promise.resolve(undefined)

/** What a push message was about (web-public/sw.js, core/internal/push/letters.go). */
function noticeOf(note: Notification): [string, MailNotice] | undefined {
  const { mail, ids } = (note.data ?? {}) as { mail?: string; ids?: string[] }
  if (mail?.startsWith('mail:')) return [mail, { ids: [mail.slice('mail:'.length)] }]
  if (!mail?.startsWith('mailbox:')) return undefined
  return [mail, { ids: ids ?? [], box: mail.slice('mailbox:'.length) }]
}

const shown = async (tag?: string): Promise<Notification[]> =>
  (await (await registration())?.getNotifications?.(tag ? { tag } : undefined)) ?? []

/**
 * Takes the notifications away of mail that was read, moved or removed, here or on another screen.
 * A browser that is closed hears it from the core, when it can (core/internal/push/read.go).
 */
export async function clearReadMail(boxes: () => readonly Mailbox[]): Promise<void> {
  const desktop = !!window.atrium
  const notices = desktop
    ? [...told]
    : (await shown()).map(noticeOf).filter((n): n is [string, MailNotice] => !!n)
  if (!notices.length) return
  const ids = [...new Set(notices.flatMap(([, n]) => n.ids))]
  const unread = new Set<string>()
  for (let i = 0; i < ids.length; i += MAX_IDS)
    for (const id of await getClient().mail.unread(ids.slice(i, i + MAX_IDS))) unread.add(id)
  for (const [tag, n] of notices) {
    const count = boxes().find((b) => b.id === n.box)?.unread ?? 0
    if (n.ids.length ? n.ids.some((id) => unread.has(id)) : count > (n.before ?? 0)) continue
    if (desktop) {
      if (told.get(tag) !== n) continue // a newer one took its place
      told.delete(tag)
      clearNotification(tag)
    } else {
      for (const note of await shown(tag))
        if (String(noticeOf(note)?.[1].ids) === String(n.ids)) note.close()
    }
  }
}
