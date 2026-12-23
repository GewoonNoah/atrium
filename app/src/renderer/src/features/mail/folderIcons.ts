import { Archive, File, Inbox, Send, ShieldAlert, Trash2, type LucideIcon } from 'lucide-react'
import type { MailRole } from '@/api/mail'

export const ROLE_ICONS: Record<MailRole, LucideIcon> = {
  inbox: Inbox,
  drafts: File,
  sent: Send,
  archive: Archive,
  junk: ShieldAlert,
  trash: Trash2,
}

export const countText = (n: number): string => (n > 999 ? '999+' : String(n))
