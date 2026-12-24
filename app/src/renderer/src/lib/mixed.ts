import type { MailMessage } from '@/api/mail'
import { placeOf } from './mail'
import type { Conversation } from './merge'

/** A row of the inbox when mail is among the chats. */
export type InboxRow =
  | { type: 'chat'; key: string; conversation: Conversation }
  | { type: 'mail'; key: string; id: string }

const PREFIX = 'mail:'

/** The key of a mail in the inbox, beside "c:…" for people and "chat:…" for chats. */
export const mailRowKey = (id: string): string => PREFIX + id

export const mailOfRow = (key: string | null | undefined): string | null =>
  key?.startsWith(PREFIX) ? key.slice(PREFIX.length) : null

/**
 * Chats and mail in one list, newest first; pinned chats stay on top. While there is `more` mail
 * than was read, the list ends at the last one: older chats would hide that mail is missing between
 * them.
 */
export function mixRows(
  chats: readonly Conversation[],
  mails: readonly Pick<MailMessage, 'id' | 'date' | 'returned_at'>[],
  more: boolean,
): InboxRow[] {
  const out: InboxRow[] = []
  let at = 0
  const addMail = (until: number): void => {
    for (let m = mails[at]; m && placeOf(m) > until; m = mails[++at])
      out.push({ type: 'mail', key: mailRowKey(m.id), id: m.id })
  }
  for (const c of chats) {
    if (!c.pinned) {
      addMail(c.lastActivityAt)
      if (more && at >= mails.length && mails.length > 0) return out
    }
    out.push({ type: 'chat', key: c.key, conversation: c })
  }
  addMail(-Infinity)
  return out
}
