import { Archive, Filter, Trash2 } from 'lucide-react'
import { getClient } from '@/api/session'
import type { MailNewsletter } from '@/api/mail'
import { useNow } from '@/hooks/useNow'
import { personName } from '@/lib/mail'
import { formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { askClear, askLeave } from '../leave'
import { Line, LineTool, Page, PageState, useMailData } from './kit'
import { MailFace } from '../MailFace'

export default function Newsletters() {
  const mail = useMailData(() => getClient().mail.newsletters())
  const never = mail.data?.filter((n) => n.opened === 0 && n.count > 2 && !n.left_at).length ?? 0
  return (
    <Page
      title="Newsletters"
      sub={
        never > 1
          ? `You never opened ${never} of these in Atrium. The busiest is on top.`
          : 'Who sends you mail in bulk, the busiest on top.'
      }
    >
      <PageState
        from={mail}
        empty={
          <>
            <h2>No newsletters</h2>
            <p>Mail from a mailing list shows up here by itself.</p>
          </>
        }
      />
      <ul className="mail-lines">
        {mail.data?.map((n) => (
          <Letter key={`${n.mailbox_id} ${n.key}`} n={n} />
        ))}
      </ul>
    </Page>
  )
}

function Letter({ n }: { n: MailNewsletter }) {
  const now = useNow()
  const who = personName(n.from)
  const count = n.count === 1 ? '1 mail' : `${n.count} mails`
  const opened = n.opened === 0 ? 'none opened' : `${n.opened} opened`
  const { openMail, setMailSearch, openDialog } = useStore.getState()
  return (
    <Line
      mark={<MailFace who={n.from} size={34} />}
      title={who}
      sub={
        <>
          {`${count}, ${opened}`}
          {n.unread > 0 && ` · ${n.unread} unread`}
          {n.left_at ? (
            n.since ? (
              <span className="warn">
                {n.since === 1
                  ? ' · 1 more came after you unsubscribed'
                  : ` · ${n.since} more came after you unsubscribed`}
              </span>
            ) : (
              ` · Unsubscribed ${formatRelative(n.left_at, now)}`
            )
          ) : null}
        </>
      }
      time={formatRelative(n.last, now)}
      box={n.mailbox_id}
      onOpen={() => {
        openMail({ mailbox: n.mailbox_id, folder: null })
        setMailSearch(n.from.email)
      }}
    >
      {n.way && (!n.left_at || !!n.since) && (
        <button
          type="button"
          className="btn"
          aria-label={`Unsubscribe from ${who}`}
          onClick={() => void askLeave(n.message_id)}
        >
          Unsubscribe
        </button>
      )}
      <LineTool
        icon={Archive}
        label={`Archive all mail of ${who}`}
        onClick={() => void askClear(n.mailbox_id, n.from, 'archive')}
      />
      <LineTool
        icon={Trash2}
        label={`Move all mail of ${who} to the trash`}
        onClick={() => void askClear(n.mailbox_id, n.from, 'trash')}
      />
      <LineTool
        icon={Filter}
        label={`Make a rule for ${who}`}
        onClick={() =>
          openDialog({
            type: 'mail-rule',
            rule: {
              name: who.slice(0, 60),
              enabled: true,
              when: { from: [n.from.email] },
              then: { move: 'archive', notify: 'never' },
            },
          })
        }
      />
    </Line>
  )
}
