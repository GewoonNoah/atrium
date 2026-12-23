import { AlarmClock, BellRing, SendHorizontal, TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type { Reminder, Scheduled } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { useAllConversations } from '@/hooks/useConversations'
import { useNow } from '@/hooks/useNow'
import { displayName } from '@/lib/files'
import { tcore, td } from '@/lib/i18n'
import { filterConversations, type Conversation } from '@/lib/merge'
import { formatClock, formatRelative, startOfDay } from '@/lib/time'
import { todayOf, type TodayChats } from '@/lib/today'
import { useStore } from '@/store'
import { inboxFilter } from '@/store/selectors'
import { attempt, Line, LineTool, Section } from './mail/pages/kit'

const DAY = 86_400_000
const SHOWN = 6

/** What the chats of every network have for today. */
export function useTodayChats(): TodayChats {
  const all = useAllConversations()
  const reminders = useStore((s) => s.reminders)
  const scheduled = useStore((s) => s.scheduled)
  const labels = useStore((s) => s.labels)
  const prefs = useStore((s) => s.prefs)
  const now = useNow()
  return useMemo(() => {
    const filter = (tab: 'all' | 'later') =>
      filterConversations(
        all,
        inboxFilter(
          {
            tab,
            networkFilter: null,
            accountFilter: null,
            labelFilter: null,
            labels,
            drafts: {},
            prefs,
          },
          now,
        ),
      )
    return todayOf(
      {
        shown: filter('all'),
        later: filter('later'),
        reminders: Object.values(reminders),
        scheduled: Object.values(scheduled),
      },
      now,
      startOfDay(startOfDay(now) + DAY + DAY / 2),
    )
  }, [all, reminders, scheduled, labels, prefs, now])
}

export function TodayChatSections({ today: t }: { today: TodayChats }) {
  const now = useNow()
  const { setTab, openDialog } = useStore.getState()
  return (
    <>
      {t.going.some((m) => m.error) && (
        <Section title="Not sent">
          <ul className="mail-lines">
            {t.going
              .filter((m) => m.error)
              .map((m) => (
                <PlannedChat key={m.id} m={m} />
              ))}
          </ul>
        </Section>
      )}
      {t.reminders.length > 0 && (
        <Section
          title="Reminders"
          action={
            <button className="link-btn" onClick={() => openDialog({ type: 'reminders' })}>
              See all
            </button>
          }
        >
          <ul className="mail-lines">
            {t.reminders.map((r) => (
              <ReminderLine key={r.id} r={r} />
            ))}
          </ul>
        </Section>
      )}
      <ChatLines
        title="Waiting for your answer"
        list={t.waiting}
        time={(c) => formatRelative(c.lastMessage?.timestamp ?? 0, now)}
        onAll={() => setTab('unanswered')}
      />
      <ChatLines
        title="Somebody mentioned you"
        list={t.mentioned}
        time={(c) => formatRelative(c.lastActivityAt, now)}
      />
      {t.going.some((m) => !m.error) && (
        <Section title="Messages that go out today">
          <ul className="mail-lines">
            {t.going
              .filter((m) => !m.error)
              .map((m) => (
                <PlannedChat key={m.id} m={m} />
              ))}
          </ul>
        </Section>
      )}
      <ChatLines
        title="Chats that come back today"
        list={t.back}
        time={(c) => formatClock(c.snoozedUntil ?? 0)}
        onAll={() => setTab('later')}
      />
    </>
  )
}

function ChatLines({
  title,
  list,
  time,
  onAll,
}: {
  title: string
  list: Conversation[]
  time: (c: Conversation) => string
  /** Opens the same list in the inbox. */
  onAll?: () => void
}) {
  const [more, setMore] = useState(false)
  if (list.length === 0) return null
  const shown = more ? list : list.slice(0, SHOWN)
  return (
    <Section
      title={title}
      action={
        onAll && (
          <button className="link-btn" onClick={onAll}>
            See all
          </button>
        )
      }
    >
      <ul className="mail-lines">
        {shown.map((c) => (
          <Line
            key={c.key}
            mark={
              <Avatar
                name={c.title}
                seed={c.chatIds[0] ?? c.key}
                url={c.avatarUrl}
                size={34}
                networks={c.networks}
              />
            }
            title={<bdi>{displayName(c.title)}</bdi>}
            sub={
              c.kind === 'dm' || !c.lastMessage
                ? tcore(c.lastMessage?.text ?? '')
                : `${displayName(c.lastMessage.sender_name)}: ${tcore(c.lastMessage.text)}`
            }
            time={time(c)}
            onOpen={() => useStore.getState().openConversation(c.key)}
          />
        ))}
      </ul>
      {list.length > shown.length && (
        <button className="btn today-more" onClick={() => setMore(true)}>
          {`Show ${list.length - shown.length} more`}
        </button>
      )}
    </Section>
  )
}

function ReminderLine({ r }: { r: Reminder }) {
  const chat = useStore((s) => s.chats[r.chat_id]?.title)
  const now = useNow()
  return (
    <Line
      mark={
        <span className={`mail-mark${r.at < now ? ' warn' : ''}`} aria-hidden="true">
          <BellRing size={17} />
        </span>
      }
      title={r.note || r.text || 'The chat'}
      sub={displayName(r.chat_title ?? chat ?? '')}
      time={formatClock(r.at)}
      onOpen={() => void useStore.getState().openReminder(r)}
    />
  )
}

function PlannedChat({ m }: { m: Scheduled }) {
  const chat = useStore((s) => s.chats[m.chat_id]?.title)
  const { openDialog, openChat } = useStore.getState()
  return (
    <Line
      mark={
        <span className={`mail-mark${m.error ? ' warn' : ''}`} aria-hidden="true">
          {m.error ? <TriangleAlert size={17} /> : <SendHorizontal size={17} />}
        </span>
      }
      title={displayName(chat ?? '') || 'Chat'}
      sub={m.error ? `${td(m.error)} · ${m.text}` : m.text}
      warn={!!m.error}
      time={formatClock(m.send_at)}
      onOpen={() => openChat(m.chat_id)}
    >
      <LineTool
        icon={AlarmClock}
        label="Another time"
        onClick={() => openDialog({ type: 'reschedule', id: m.id })}
      />
      <LineTool
        icon={SendHorizontal}
        label="Send now"
        onClick={() => attempt(getClient().sendScheduled(m.id), 'Sent')}
      />
    </Line>
  )
}
