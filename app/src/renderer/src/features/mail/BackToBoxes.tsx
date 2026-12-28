import { ChevronLeft } from 'lucide-react'
import { usePhone } from '@/hooks/useNarrow'
import { useStore } from '@/store'
import { boxProblem } from './BoxMark'

/** On a phone: from a list or a page of mail to the overview of all mailboxes and their folders. */
export function BackToBoxes() {
  const phone = usePhone()
  // Today is also a page outside mail.
  const inMail = useStore((s) => s.view === 'mail')
  const trouble = useStore((s) => s.mail.boxes.some((b) => boxProblem(b, s.mail.web[b.id])))
  if (!phone || !inMail) return null
  return (
    <button
      className="icon-btn small mail-to-boxes"
      aria-label="Mailboxes"
      onClick={() => useStore.getState().openMailboxes()}
    >
      <ChevronLeft size={24} aria-hidden="true" />
      {trouble && <span className="status-dot warn" role="img" aria-label="Needs you" />}
    </button>
  )
}
