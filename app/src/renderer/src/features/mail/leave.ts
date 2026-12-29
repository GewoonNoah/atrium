import { getClient } from '@/api/session'
import type { MailLeaving, MailMessage, MailRole } from '@/api/mail'
import { personName } from '@/lib/mail'
import { td } from '@/lib/i18n'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'

/** What exactly happens when somebody leaves a mailing list, in one or two sentences. */
export function leavingText(l: MailLeaving): string {
  const box = useStore.getState().mail.boxes.find((b) => b.id === l.mailbox_id)
  if (l.way === 'one_click')
    return `Atrium sends one request to ${l.to}, with the address that is in this mail and nothing else. No page opens.`
  if (l.way === 'mail')
    return `Atrium sends a mail from ${box?.email ?? 'this mailbox'} to ${l.to}, as this list asks. There is nothing else in it.`
  return `This list only has a page for it. Atrium opens ${l.to} in your browser and you finish it there.`
}

/** Looks up how a list can be left, shows it, and does it after a yes. */
export async function askLeave(messageId: string): Promise<void> {
  const { openDialog, showToast } = useStore.getState()
  let plan: MailLeaving
  try {
    plan = await getClient().mail.leaving(messageId)
  } catch (error) {
    return showToast(errorMessage(error, 'Could not find out how to unsubscribe'), {
      tone: 'error',
    })
  }
  const who = personName(plan.from)
  const web = plan.way === 'web'
  openDialog({
    type: 'confirm',
    title: `Unsubscribe from ${who}?`,
    text: [leavingText(plan), plan.problem ? td(plan.problem) : ''].filter(Boolean).join(' '),
    action: web ? 'Open the page' : 'Unsubscribe',
    danger: !web,
    run: async () => {
      if (web) {
        window.open(plan.url, '_blank', 'noopener')
        return
      }
      const done = await getClient().mail.leave(messageId)
      if (!done.done) throw new Error(done.problem || 'That did not work. Try again.')
      // The page with newsletters shows it from now on.
      useStore.setState((s) => ({ mail: { ...s.mail, version: s.mail.version + 1 } }))
      showToast(`Unsubscribed from ${who}. It can take a few days before it stops.`, {
        tone: 'done',
      })
    },
  })
}

const MAX = 2000

/** The mail of one address in the inbox of a mailbox. */
export async function mailOf(mailbox: string, email: string): Promise<MailMessage[]> {
  const out: MailMessage[] = []
  let last: MailMessage | undefined
  for (let more = true; more && out.length < MAX;) {
    const page = await getClient().mail.list({
      mailbox,
      role: 'inbox',
      q: email,
      limit: 200,
      before: last?.date,
      before_id: last?.id,
    })
    // The search also finds the address in the text of other mail.
    out.push(...page.messages.filter((m) => m.from.email.toLowerCase() === email.toLowerCase()))
    last = page.messages.at(-1)
    more = page.more && !!last
  }
  return out
}

/** Archives or trashes everything of one sender in an inbox, after showing how much that is. */
export async function askClear(
  mailbox: string,
  from: { name?: string; email: string },
  role: Extract<MailRole, 'archive' | 'trash'>,
): Promise<void> {
  const s = useStore.getState()
  let list: MailMessage[]
  try {
    list = await mailOf(mailbox, from.email)
  } catch (error) {
    return s.showToast(errorMessage(error), { tone: 'error' })
  }
  const who = personName(from)
  if (list.length === 0) return s.showToast(`There is no mail of ${who} in the inbox`)
  const n = list.length
  s.openDialog({
    type: 'confirm',
    title:
      role === 'archive'
        ? `Archive ${n} mails of ${who}?`
        : `Move ${n} mails of ${who} to the trash?`,
    text: `This is everything from ${from.email} in this inbox. You can undo it right after.`,
    action: role === 'archive' ? 'Archive' : 'Move to the trash',
    danger: role === 'trash',
    run: () => {
      s.adoptMail(list)
      void s.moveMail(
        list.map((m) => m.id),
        { role },
      )
    },
  })
}
