import { useEffect, type ReactNode } from 'react'
import type { AgentRequest } from '@/api/types'
import type { MailAnswer, MailInvite, MailRule } from '@/api/mail'
import { td } from '@/lib/i18n'
import { ANSWERS, answerLabel, repeatText, whenText } from '@/lib/invite'
import { formatAddress, senderLine } from '@/lib/mail'
import { thenLines, whenLines } from '@/lib/mailRules'
import { formatFileSize } from '@/lib/time'
import { useStore } from '@/store'
import { Modal, useAction } from '../dialogs/kit'
import { changePlanned, mailWhen } from './compose'
import { leavingText } from './leave'
import { mailQuestionTitle } from './questionTitle'

/** Whether everything that a question is about came along, so that it can be shown. */
function isComplete(r: AgentRequest): boolean {
  switch (r.action) {
    case 'mail_add':
    case 'mail_remove':
      return true
    case 'mail_send':
      return !!r.mail
    case 'mail_signature':
      return !!r.signature
    case 'mail_folder_remove':
      return !!r.folder
    case 'mail_rule':
    case 'mail_rule_remove':
      return !!r.rule
    case 'mail_unsubscribe':
      return !!r.unsubscribe
    case 'mail_invite':
      return !!r.invite?.organizer && ANSWERS.some((a) => a.said === r.answer)
    default:
      return false
  }
}

const YES: Record<string, string> = {
  mail_add: 'Add',
  mail_remove: 'Remove mailbox',
  mail_rule: 'Make rule',
  mail_rule_remove: 'Remove rule',
  mail_unsubscribe: 'Unsubscribe',
  mail_invite: 'Send answer',
  mail_signature: 'Change signature',
  mail_folder_remove: 'Delete folder',
}
const DONE: Record<string, string> = {
  mail_add: 'Added',
  mail_remove: 'Removed',
  mail_rule: 'Rule saved',
  mail_rule_remove: 'Rule removed',
  mail_unsubscribe: 'Unsubscribed',
  mail_invite: 'Your answer was sent',
  mail_signature: 'Signature changed',
  mail_folder_remove: 'Folder deleted',
}

/** What an AI agent wants with mail. Everything but adding a mailbox has the focus on "No". */
export function MailQuestion({ request }: { request: AgentRequest }) {
  const boxes = useStore((s) => s.mail.boxes)
  const { acceptAgentLogin, answerAgent, showToast } = useStore.getState()
  const { busy, error, run } = useAction()
  const box = boxes.find(
    (b) =>
      b.id === (request.unsubscribe?.mailbox_id ?? request.mailbox_id ?? request.mail?.mailbox_id),
  )
  const wanted = request.mailboxes ?? []
  const add = request.action === 'mail_add'
  const send = request.action === 'mail_send'
  const password = wanted.some((m) => m.provider === 'gmail' || m.provider === 'imap')
  // The same as NeedsForm in the core: a shared mailbox opens with a sign-in that is there.
  const form = add && (password || wanted.some((m) => m.provider === 'microsoft' && !m.session_of))
  const shared = wanted.length > 0 && wanted.every((m) => m.session_of)

  const no = (): void => {
    void run(async () => void (await answerAgent(request, 'declined')))
  }
  /** A mail of the outbox can be changed first. That is a no: what the agent asked about is another version. */
  const change = (id: string): void => {
    void run(async () => {
      await answerAgent(request, 'declined')
      await changePlanned({ id, rev: 0 })
    })
  }
  const yes = (): void => {
    void run(async () => {
      if (form) return acceptAgentLogin(request)
      // The core does it now, exactly as it was asked.
      const { status, error: problem } = await answerAgent(request, 'accepted')
      if (status === 'failed')
        showToast(problem ? td(problem) : 'That did not work', { tone: 'error' })
      else
        showToast(request.send_at ? 'Planned' : send ? 'Sent' : (DONE[request.action] ?? 'Done'), {
          tone: 'done',
        })
    })
  }

  let text: ReactNode
  if (send && request.outbox_id)
    text = request.send_at
      ? 'This mail is in your outbox. Your AI agent asks to send it at another time.'
      : 'This mail is in your outbox. Your AI agent asks to send it now. After sending it cannot be taken back.'
  else if (send && request.send_at)
    text = `Your AI agent wrote this and wants to send it later from ${box ? `${box.name} (${box.email})` : 'your mailbox'}. Until then you find it in your outbox.`
  else if (request.action === 'mail_rule')
    text =
      'Your AI agent asks for this. The rule works on new mail by itself, until you turn it off. You can undo what it does.'
  else if (request.action === 'mail_rule_remove')
    text = 'Your AI agent asks to remove this rule. New mail is left alone from then on.'
  else if (request.action === 'mail_unsubscribe')
    text = `Your AI agent asks for this. ${request.unsubscribe ? leavingText(request.unsubscribe) : ''}`
  else if (request.action === 'mail_invite')
    text = 'Your AI agent asks to send this answer. It is a mail to the organiser of the event.'
  else if (request.action === 'mail_folder_remove')
    text = request.folder?.stays
      ? 'Your AI agent asks for this. The mail in it stays in All Mail.'
      : 'Your AI agent asks for this. The mail in it goes to the trash.'
  else if (request.action === 'mail_signature')
    text = `Your AI agent asks for this. It comes under every mail that you send from ${box ? `${box.name} (${box.email})` : 'this mailbox'}.`
  else if (send)
    text = `Your AI agent wrote this and wants to send it from ${box ? `${box.name} (${box.email})` : 'your mailbox'}. Read it first: after sending it cannot be taken back.`
  else if (add)
    text = shared
      ? 'Your AI agent asks for this. A shared mailbox opens with the account that has access, so you do not have to sign in.'
      : password
        ? 'Your AI agent asks for this. You type the password here in Atrium; the agent does not see it.'
        : 'Your AI agent asks for this. You sign in on the page of the provider; the agent does not see your password.'
  else
    text = `Your AI agent asks to remove ${box ? `${box.name} (${box.email})` : 'this mailbox'} from Atrium. Your mail stays on the server.`

  const title = mailQuestionTitle(request)
  const mail = request.mail
  const files = (request.mail_files ?? []).map((f) => `${f.name} (${formatFileSize(f.size)})`)
  const careful = !add
  // Never a yes to something that is not on the screen.
  if (!isComplete(request)) {
    return (
      <Modal
        label={title}
        title={title}
        sub="This version of Atrium cannot show what it is, so it can only say no. Nothing changes."
        width={440}
        onClose={no}
        onSubmit={no}
        busy={busy}
        error={error}
        foot={
          <button type="submit" className="btn" data-autofocus disabled={busy}>
            Say no
          </button>
        }
      >
        {null}
      </Modal>
    )
  }
  return (
    <Modal
      label={title}
      title={title}
      sub={text}
      width={send ? 620 : 440}
      onClose={no}
      onSubmit={yes}
      busy={busy}
      error={error}
      foot={
        <>
          <button
            type="button"
            className="btn"
            data-autofocus={careful ? '' : undefined}
            disabled={busy}
            onClick={no}
          >
            {careful ? 'No' : 'Not now'}
          </button>
          {send && request.outbox_id && !request.send_at && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => request.outbox_id && change(request.outbox_id)}
            >
              Change it first
            </button>
          )}
          <button
            type="submit"
            className={`btn ${/_remove$/.test(request.action) ? 'danger solid' : 'primary'}`}
            data-autofocus={careful ? undefined : ''}
            disabled={busy}
          >
            {send
              ? busy
                ? 'One moment…'
                : request.send_at
                  ? 'Send later'
                  : 'Send'
              : form
                ? 'Continue'
                : request.action === 'mail_rule' && request.rule?.id
                  ? 'Change rule'
                  : (YES[request.action] ?? 'Yes')}
          </button>
        </>
      }
    >
      {send && mail ? (
        <div className="mail-ask">
          <dl className="mail-people">
            <dt>From</dt>
            <dd>{box ? senderLine(box) : mail.mailbox_id}</dd>
            <dt>To</dt>
            <dd>{mail.to.map(formatAddress).join(', ') || '–'}</dd>
            {mail.cc.length > 0 && (
              <>
                <dt>Cc</dt>
                <dd>{mail.cc.map(formatAddress).join(', ')}</dd>
              </>
            )}
            {mail.bcc.length > 0 && (
              <>
                <dt>Bcc</dt>
                <dd>{mail.bcc.map(formatAddress).join(', ')}</dd>
              </>
            )}
            <dt>Subject</dt>
            <dd>{mail.subject || 'No subject'}</dd>
            {!!request.send_at && (
              <>
                <dt>Goes out</dt>
                <dd>{mailWhen(request.send_at)}</dd>
              </>
            )}
          </dl>
          {mail.forward_id && (
            <p className="dlg-note">The files of the mail it forwards go along.</p>
          )}
          {files.length > 0 && <p className="dlg-note">{`With ${files.join(', ')}.`}</p>}
          {!!mail.remind_days && (
            <p className="dlg-note">{`You get a reminder when nobody answers in ${mail.remind_days} days.`}</p>
          )}
          <pre className="mail-ask-text">{mail.text}</pre>
          {request.signed && (
            <>
              <p className="dlg-note">
                Your signature comes below it. That is the one of the web page, or else this one:
              </p>
              <pre className="mail-ask-text">{request.signed}</pre>
            </>
          )}
        </div>
      ) : request.signature ? (
        <SignatureShown signature={request.signature} />
      ) : request.folder ? (
        <dl className="mail-people mail-ask-facts">
          <dt>Folder</dt>
          <dd dir="auto">{request.folder.name}</dd>
          <dt>Mailbox</dt>
          <dd>{box ? `${box.name} <${box.email}>` : request.mailbox_id}</dd>
          <dt>In it</dt>
          <dd>{request.folder.total === 1 ? '1 mail' : `${request.folder.total} mails`}</dd>
        </dl>
      ) : request.rule ? (
        <RuleShown request={request} rule={request.rule} />
      ) : request.unsubscribe ? (
        <dl className="mail-people mail-ask-facts">
          <dt>Newsletter</dt>
          <dd>{formatAddress(request.unsubscribe.from)}</dd>
          <dt>{request.unsubscribe.way === 'mail' ? 'A mail to' : 'A request to'}</dt>
          <dd>{request.unsubscribe.to}</dd>
          {box && (
            <>
              <dt>Mailbox</dt>
              <dd>{`${box.name} <${box.email}>`}</dd>
            </>
          )}
          {request.unsubscribe.problem && (
            <>
              <dt>Note</dt>
              <dd>{td(request.unsubscribe.problem)}</dd>
            </>
          )}
        </dl>
      ) : request.invite && request.answer ? (
        <InviteShown invite={request.invite} answer={request.answer} />
      ) : add && wanted.length > 0 ? (
        <ul className="mail-ask-list">
          {wanted.map((m) => (
            <li key={m.email}>
              {m.name ? `${m.name} <${m.email}>` : m.email}
              {m.session_of && (
                <div className="dlg-meta">
                  {`Shared mailbox, opens with ${boxes.find((b) => b.id === m.session_of)?.email ?? m.session_of}`}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </Modal>
  )
}

function InviteShown({ invite: i, answer }: { invite: MailInvite; answer: MailAnswer }) {
  return (
    <dl className="mail-people mail-ask-facts">
      <dt>Answer</dt>
      <dd>{answerLabel(answer)}</dd>
      <dt>Event</dt>
      <dd dir="auto">{i.title || 'Without a title'}</dd>
      <dt>When</dt>
      <dd>
        <div>{whenText(i)}</div>
        {i.repeats && <div>{repeatText(i.repeats)}</div>}
      </dd>
      <dt>To</dt>
      <dd>{i.organizer ? formatAddress(i.organizer) : ''}</dd>
      <dt>From</dt>
      <dd>{i.from}</dd>
      {i.warning && (
        <>
          <dt>Note</dt>
          <dd>{td(i.warning)}</dd>
        </>
      )}
    </dl>
  )
}

function SignatureShown({ signature: s }: { signature: NonNullable<AgentRequest['signature']> }) {
  return (
    <div className="mail-ask">
      <p className="dlg-note">New signature</p>
      <pre className="mail-ask-text">{s.text || 'No signature'}</pre>
      {!!s.pictures && (
        <p className="dlg-note">
          {s.pictures === 1 ? 'With 1 picture.' : `With ${s.pictures} pictures.`}
        </p>
      )}
      {s.was && (
        <>
          <p className="dlg-note">Now</p>
          <pre className="mail-ask-text">{s.was}</pre>
        </>
      )}
    </div>
  )
}

/** A rule in words, exactly as it will work. */
function RuleShown({ request, rule }: { request: AgentRequest; rule: MailRule }) {
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === rule.mailbox_id))
  const folders = useStore((s) => (box ? s.mail.folders[box.id] : undefined))
  const folder = rule.then.folder_id
  useEffect(() => {
    // The name of the folder it moves to has to be on the screen.
    if (box && folder) void useStore.getState().loadMailFolders(box.id)
  }, [box, folder])
  const hits = request.rule_hits
  return (
    <div className="mail-ask">
      <dl className="mail-people mail-ask-facts">
        {rule.name && (
          <>
            <dt>Name</dt>
            <dd>{rule.name}</dd>
          </>
        )}
        <dt>Mailbox</dt>
        <dd>{rule.mailbox_id ? (box?.name ?? rule.mailbox_id) : 'All mailboxes'}</dd>
        <dt>When</dt>
        <dd>
          {whenLines(rule.when).map((l) => (
            <div key={l}>{l}</div>
          ))}
        </dd>
        <dt>Then</dt>
        <dd>
          {thenLines(rule, folders).map((l) => (
            <div key={l}>{l}</div>
          ))}
          {!rule.enabled && <div>The rule is off</div>}
        </dd>
      </dl>
      {hits !== undefined && (
        <p className="dlg-note">
          {hits === 0
            ? 'It would hit no mail in the inbox now.'
            : hits === 1
              ? 'It would hit 1 mail in the inbox now.'
              : `It would hit ${hits} mails in the inbox now.`}
        </p>
      )}
    </div>
  )
}
