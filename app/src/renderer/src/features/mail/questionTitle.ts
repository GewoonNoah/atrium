import type { AgentRequest } from '@/api/types'
import { personName } from '@/lib/mail'

/** The title of a question, also for the notification about it. */
export function mailQuestionTitle(request: AgentRequest): string {
  const count = request.mailboxes?.length ?? 0
  if (request.action === 'mail_send') {
    if (request.outbox_id)
      return request.send_at
        ? 'Send this planned mail at another time?'
        : 'Send this planned mail now?'
    return request.send_at ? 'Send this mail later?' : 'Send this mail?'
  }
  if (request.action === 'mail_rule')
    return request.rule?.id ? 'Change this mail rule?' : 'Make this mail rule?'
  if (request.action === 'mail_rule_remove') return 'Remove this mail rule?'
  if (request.action === 'mail_unsubscribe')
    return request.unsubscribe
      ? `Unsubscribe from ${personName(request.unsubscribe.from)}?`
      : 'Unsubscribe from a newsletter?'
  if (request.action === 'mail_invite') return 'Answer this invitation?'
  if (request.action === 'mail_signature') return 'Change the signature of a mailbox?'
  if (request.action === 'mail_folder_remove') return 'Delete this mail folder?'
  if (request.action === 'mail_remove') return 'Remove a mailbox?'
  if (request.action !== 'mail_add') return 'Your AI agent asks something new'
  return count > 1 ? `Add ${count} mailboxes?` : 'Add a mailbox?'
}
