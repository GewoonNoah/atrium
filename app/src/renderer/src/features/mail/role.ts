import type { MailFolder, MailMessage, MailRole } from '@/api/mail'
import { messageFolder, pageDoesMore, webMailOf } from '@/lib/mail'
import { useStore } from '@/store'

/** The folder a mail is in, and what that folder is for. */
export function useMailRole(m: MailMessage | undefined): {
  folder: MailFolder | undefined
  role: MailRole | undefined
} {
  const folder = useStore((s) => m && messageFolder(m, s.mail.folders[m.mailbox_id]))
  const role = useStore((s) => {
    // The list says where web mail is: what was thrown away has a way back.
    const { role: listed } = s.mail.view
    return folder?.role ?? (m?.web && m.folder && !s.mail.page ? listed : undefined)
  })
  return { folder, role: role || undefined }
}

/** The mailbox of these mails, or null when they are of several or Atrium cannot move them there. */
export function mailboxOf(ids: readonly string[]): string | null {
  const { messages, boxes: all } = useStore.getState().mail
  const boxes = new Set(ids.map((id) => messages[id]?.mailbox_id))
  const [first] = boxes
  if (boxes.size !== 1 || !first) return null
  return !ids.some(webMailOf) || pageDoesMore(all.find((b) => b.id === first)) ? first : null
}
