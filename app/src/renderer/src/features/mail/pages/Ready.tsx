import { Pencil, Send, Sparkles, Trash2, TriangleAlert } from 'lucide-react'
import { useMemo } from 'react'
import { Avatar } from '@/components/Avatar'
import { useNow } from '@/hooks/useNow'
import { formatAddress, personName } from '@/lib/mail'
import { gapParts, isReadyAnswer } from '@/lib/mailAnswers'
import type { MailDraft } from '@/lib/mailDrafts'
import { ownWords } from '@/lib/mailText'
import { td } from '@/lib/i18n'
import { formatRelative } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useAiReady } from '../../chatActions'
import { BoxTag } from '../BoxMark'
import { sendMail } from '../compose'
import { answerable, prepareAnswers, useAnswers } from '../ready'
import { LineTool, Page, useBoxOf } from './kit'

/** Answers that the AI service wrote ahead, to read, change and send one by one. */
export default function Ready() {
  const drafts = useStore((s) => s.mail.drafts)
  const list = useMemo(() => drafts.filter(isReadyAnswer).toReversed(), [drafts])
  const { busy, ahead, problem } = useAnswers()
  const ready = useAiReady()
  const { openSettings } = useStore.getState()
  return (
    <Page
      title="Answers ready"
      sub="Your AI service wrote these. Nothing goes out until you press Send."
      actions={ready && <PrepareButton />}
    >
      {busy.length > 0 && (
        <p className="ready-busy" role="status">
          <span className="spinner" aria-hidden="true" />
          {busy.length === 1 ? 'Writing an answer…' : `Writing ${busy.length} answers…`}
        </p>
      )}
      {problem && busy.length === 0 && (
        <p className="ready-problem">{`The last answer was not made: ${td(problem)}`}</p>
      )}
      {list.length > 0 && (
        <ul className="ready-list">
          {list.map((d) => (
            <Answer key={d.id} draft={d} />
          ))}
        </ul>
      )}
      {list.length === 0 && busy.length === 0 && (
        <div className="empty">
          <Sparkles size={30} strokeWidth={1.5} aria-hidden="true" />
          <h2>No answers are waiting</h2>
          <p>
            {!ready
              ? 'Add your AI service first. It can also be a model on your own computer.'
              : isWebVersion
                ? 'Press “Prepare answers” for your unread mail.'
                : ahead
                  ? 'When a person writes you, the answer shows up here.'
                  : 'Press “Prepare answers” for your unread mail, or let Atrium do it for new mail by itself.'}
          </p>
          {(!ready || (!ahead && !isWebVersion)) && (
            <button className="btn" onClick={() => openSettings('extras')}>
              {ready ? 'Do it by itself…' : 'Set up AI'}
            </button>
          )}
        </div>
      )}
    </Page>
  )
}

/** Answers for the unread mail of people, all at once. */
export function PrepareButton({ quiet }: { quiet?: boolean }) {
  const unread = useStore((s) => s.mail.overview?.unread.messages)
  const drafts = useStore((s) => s.mail.drafts)
  const busy = useAnswers((s) => s.busy.length > 0)
  const skipped = useAnswers((s) => s.skipped)
  // The drafts and what was skipped say which mail is done already.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => answerable(unread ?? []), [unread, drafts, skipped])
  if (quiet && list.length === 0) return null
  return (
    <button
      className={quiet ? 'link-btn' : 'btn'}
      disabled={busy || list.length === 0}
      title="Your unread mail from people goes to your AI service, with what you wrote them before"
      onClick={() => void prepareAnswers(list)}
    >
      {!quiet && <Sparkles size={15} aria-hidden="true" />}{' '}
      {busy ? 'Writing…' : list.length > 0 ? `Prepare answers (${list.length})` : 'Prepare answers'}
    </button>
  )
}

function Answer({ draft: d }: { draft: MailDraft }) {
  const now = useNow()
  const box = useBoxOf(d.mailboxId)
  const answered = useStore((s) => !!d.replyTo && !!s.mail.messages[d.replyTo]?.answered)
  const { resumeMail, dropDraft, keepDraft, openMessageMail, showToast } = useStore.getState()
  const from = d.ai?.from ?? { email: '' }
  const parts = gapParts(ownWords(d.text, d.signature).words)
  const gaps = parts.filter((p) => p.gap).length
  // The whole address: an answer can go to another one than the name says.
  const to = d.to.map(formatAddress).join(', ')
  return (
    <li className="ready-card">
      <button
        className="ready-from"
        title="Open the mail"
        onClick={() => d.replyTo && openMessageMail(d.replyTo)}
      >
        <Avatar name={personName(from)} seed={from.email} size={34} />
        <span className="ready-who">
          <span className="mail-line-top">
            <b className="truncate">
              <bdi>{personName(from)}</bdi>
            </b>
            {box && <BoxTag box={box} />}
            <span className="row-time">{formatRelative(d.ai?.date ?? d.at, now)}</span>
          </span>
          <span className="truncate">
            <span className="mail-line-subject">{d.ai?.subject || 'No subject'}</span>
            {d.ai?.snippet && <span className="mail-line-snippet"> · {d.ai.snippet}</span>}
          </span>
        </span>
      </button>
      <div className="ready-text scroll" dir="auto">
        {parts.map((p, i) => (p.gap ? <mark key={i}>{p.text}</mark> : p.text))}
      </div>
      {d.problem && <p className="ready-problem">{td(d.problem)}</p>}
      <footer>
        {d.ai?.careful ? (
          <button className="btn" onClick={() => resumeMail(d.id)}>
            <TriangleAlert size={15} aria-hidden="true" /> Look twice at this mail
          </button>
        ) : gaps > 0 ? (
          <button className="btn primary" onClick={() => resumeMail(d.id)}>
            <Pencil size={15} aria-hidden="true" />{' '}
            {gaps === 1 ? 'Fill in 1 gap' : `Fill in ${gaps} gaps`}
          </button>
        ) : (
          <>
            <button className="btn primary" onClick={() => sendMail(d.id)}>
              <Send size={15} aria-hidden="true" /> Send
            </button>
            <button className="btn" onClick={() => resumeMail(d.id)}>
              Edit
            </button>
          </>
        )}
        <span className="ready-to truncate">
          {answered ? 'You answered this mail already' : `To ${to}`}
        </span>
        <LineTool
          icon={Trash2}
          label="Throw away"
          onClick={() => {
            dropDraft(d.id)
            showToast('Thrown away', { undo: () => keepDraft(d) })
          }}
        />
      </footer>
    </li>
  )
}
