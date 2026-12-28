import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { MailOverview } from '@/api/mail'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { isMissed } from '@/calls/text'
import { useAllConversations } from '@/hooks/useConversations'
import { useNow } from '@/hooks/useNow'
import { filterConversations, type Conversation, type InboxTab } from '@/lib/merge'
import { addDays, startOfDay } from '@/lib/time'
import { shownItems } from '@/lib/agenda'
import { mergeEvents } from '@/lib/mergeEvents'
import {
  agendaOf,
  appointmentsOf,
  COMING_DAYS,
  missedOf,
  saidIn,
  todayOf,
  type Agenda,
  type TodayChats,
} from '@/lib/today'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { inboxFilter, sentLast } from '@/store/selectors'
import { recentInvites } from './mail/invites'
import { useMailData } from './mail/pages/kit'
import { usePages } from './usePages'
import { carries } from './viewer/shared'

const DAY = 86_400_000
/** The most chats that the core reads together. */
const CHATS_AT_ONCE = 20
const TYPING = 60_000

export interface Today extends TodayChats {
  agenda: Agenda
  missed: { call: Message; count: number }[]
  /** Chats with something written that was not sent. */
  drafts: { chat: Conversation; text: string }[]
  /** Strangers who wrote. */
  requests: Conversation[]
  /** What others sent since midnight, newest first. */
  media: Message[]
  files: Message[]
}

const NONE: readonly never[] = []

/** Everything of the chats that has to do with today, and with the mail everything with a time. */
export function useToday(o: MailOverview | null): Today {
  const all = useAllConversations()
  const chats = useStore((s) => s.chats)
  const sent = useStore(useShallow(sentLast))
  const reminders = useStore((s) => s.reminders)
  const scheduled = useStore((s) => s.scheduled)
  const labels = useStore((s) => s.labels)
  const drafts = useStore((s) => s.drafts)
  const prefs = useStore((s) => s.prefs)
  const hasMail = useStore((s) => s.mail.boxes.length > 0)
  const now = useNow()
  const today = startOfDay(now)

  const lists = useMemo(() => {
    const filter = (tab: InboxTab): Conversation[] =>
      filterConversations(
        all,
        inboxFilter(
          {
            tab,
            networkFilter: null,
            accountFilter: null,
            labelFilter: null,
            communityFilter: null,
            labels,
            drafts: {},
            prefs,
          },
          now,
        ),
      )
    return { shown: filter('all'), later: filter('later'), requests: filter('requests') }
  }, [all, labels, prefs, now])

  const talked = useMemo(
    () =>
      lists.shown
        .filter((c) => c.kind !== 'channel' && !c.muted && !c.blocked)
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
        .flatMap((c) => c.chatIds)
        .slice(0, CHATS_AT_ONCE)
        // In a fixed order, so that a new message in one of them asks nothing again.
        .sort()
        .join(','),
    [lists.shown],
  )
  const said = usePages(
    `said ${talked}`,
    async () => {
      if (!talked) return { messages: [], next_cursor: '' }
      const page = await getClient().messages({ chatIds: talked.split(','), limit: 200 })
      return { messages: page.messages, next_cursor: '' }
    },
    (m) => talked.split(',').includes(m.chat_id) && saidIn([m], Date.now()).length > 0,
  ).found?.messages

  const calls = usePages(
    'missed',
    () => getClient().callHistory({ missed: true, limit: 30 }),
    isMissed,
  ).found?.messages
  const media = useSharedToday('media', today)
  const files = useSharedToday('files', today)
  const invites = useMailData(
    () => (hasMail ? recentInvites() : Promise.resolve([])),
    String(hasMail),
  ).data

  const calendars = useCalendar((s) => s.overview?.calendars)
  const months = useCalendar((s) => s.months)
  const changing = useCalendar((s) => s.waiting)
  const until = addDays(today, COMING_DAYS + 1)
  useEffect(() => void useCalendar.getState().need(today, until), [today, until])
  const calendar = useMemo(
    () =>
      mergeEvents(
        shownItems(months, changing, calendars ?? [], today, until),
        prefs.calendarMerged,
      ),
    [months, changing, calendars, today, until, prefs.calendarMerged],
  )

  const agenda = useMemo(
    () =>
      agendaOf(
        {
          reminders: Object.values(reminders),
          scheduled: Object.values(scheduled),
          later: lists.later,
          planned: o?.planned ?? NONE,
          snoozed: o?.snoozed.today ?? NONE,
          events: appointmentsOf(invites ?? NONE, now),
          said: saidIn(said ?? NONE, now),
          calendar,
        },
        now,
      ),
    [reminders, scheduled, lists.later, o, invites, said, calendar, now],
  )
  const talk = useMemo(
    () => todayOf({ shown: lists.shown, scheduled: Object.values(scheduled), sent }, now),
    [lists.shown, scheduled, sent, now],
  )
  const missed = useMemo(
    () =>
      missedOf(
        calls ?? NONE,
        (id) => {
          const last = chats[id]?.last_message
          return sent[id] ?? (last?.is_me ? last.timestamp : 0)
        },
        startOfDay(today - DAY / 2),
      ),
    [calls, chats, sent, today],
  )
  const unsent = useMemo(
    () =>
      all
        .flatMap((chat) => {
          const draft = drafts[chat.key]
          // What is being typed on this page is not left behind yet.
          if (!draft?.text.trim() || draft.at > now - TYPING) return []
          return { chat, text: draft.text, at: draft.at }
        })
        .sort((a, b) => b.at - a.at),
    [all, drafts, now],
  )
  return { ...talk, agenda, missed, drafts: unsent, requests: lists.requests, media, files }
}

function useSharedToday(kind: 'media' | 'files', today: number): Message[] {
  const belongs = (m: Message): boolean => !m.sender.is_me && carries(m, kind)
  const { found } = usePages(
    `${kind} ${today}`,
    () => getClient().shared({ kind, limit: 60 }),
    belongs,
  )
  return useMemo(
    () => (found?.messages ?? []).filter((m) => m.timestamp >= today && !m.sender.is_me),
    [found, today],
  )
}
