import { getClient } from '@/api/session'
import type { MailInvite } from '@/api/mail'

const DAY = 86_400_000
/** Who invites somebody does that mostly less than three months ahead. */
const BACK = 90 * DAY
const MOST = 30
/** An answer that was given on another computer shows after this. */
const KEEP = 15 * 60_000

const read = new Map<string, { at: number; invite: Promise<MailInvite | null> }>()

/** It is read again when it is needed. */
export const forgetInvite = (id: string): void => void read.delete(id)

/** After an answer: how the invitation is now, so that it does not have to be read again. */
export const keepInvite = (invite: MailInvite): void =>
  void read.set(invite.message_id, { at: Date.now(), invite: Promise.resolve(invite) })

/** What a mail says about an event. Kept, because the file can still be on the mail server. */
function inviteOf(id: string, now: number): Promise<MailInvite | null> {
  const known = read.get(id)
  if (known && now - known.at < KEEP) return known.invite
  const invite = getClient()
    .mail.invite(id)
    .catch(() => {
      // Offline, or a calendar file without an event: another visit tries again.
      read.delete(id)
      return null
    })
  read.set(id, { at: now, invite })
  return invite
}

/** The invitations in recent mail, the newest first. */
export async function recentInvites(): Promise<MailInvite[]> {
  const now = Date.now()
  const { files } = await getClient().mail.files({
    kind: 'calendar',
    after: now - BACK,
    limit: MOST,
  })
  const ids = [...new Set(files.map((f) => f.message_id))]
  const invites = await Promise.all(ids.map((id) => inviteOf(id, now)))
  return invites.filter((i) => i !== null)
}
