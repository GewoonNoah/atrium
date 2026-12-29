import { isUnder } from '@shared/noticeTag'
import { create } from 'zustand'
import type { Mailbox, MailMessage } from '@/api/mail'
import { useLock } from './appLock'
import type { Face } from './noticeIcon'

/** A notification in Atrium itself, for somebody who is busy in it (lib/front.ts). */
export interface Notice {
  title: string
  body: string
  /** What a click opens, as in a notification of the computer. */
  chatId: string
  /** The conversation of that chat, for a window that shows only one. */
  key?: string
  /** A newer one with the same tag takes its place. */
  tag: string
  face?: Face
  /** The account a chat is on, to tell several on one network apart. */
  accountId?: string
  /** The address of a meeting that begins. */
  join?: string
  /** The mail it is about, for the photo or logo of who sent it. */
  mail?: MailMessage
  /** The mailbox it is about, for its logo: on the sender of one mail, else by itself. */
  box?: Mailbox
}

/** More would cover too much of the page. */
const MOST = 3

interface Notices {
  /** The newest first. `id` is new each time, so a change starts its time again. */
  list: (Notice & { id: number })[]
}

export const useNotices = create<Notices>()(() => ({ list: [] }))

let count = 0

export function addNotice(notice: Notice): void {
  const id = (count += 1)
  useNotices.setState(({ list }) => ({
    list: [{ ...notice, id }, ...list.filter((n) => n.tag !== notice.tag)].slice(0, MOST),
  }))
}

/** Takes one away, or all those of a chat. */
export function dropNotice(tag: string): void {
  if (useNotices.getState().list.some((n) => isUnder(n.tag, tag)))
    useNotices.setState(({ list }) => ({ list: list.filter((n) => !isUnder(n.tag, tag)) }))
}

// They say who wrote, so they do not wait behind the lock.
useLock.subscribe((s) => {
  if (s.locked && useNotices.getState().list.length > 0) useNotices.setState({ list: [] })
})
