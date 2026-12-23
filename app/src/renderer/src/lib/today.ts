import type { Reminder, Scheduled } from '@/api/types'
import type { Conversation } from './merge'

const DAY = 86_400_000
/** What has been waiting longer than this is no news of today. */
export const WAITING_DAYS = 14

export interface TodayChats {
  /** People who wrote last and wait for an answer, the newest first. */
  waiting: Conversation[]
  /** Groups in which somebody named the user. */
  mentioned: Conversation[]
  reminders: Reminder[]
  /** Messages that go out today, or did not go out. */
  going: Scheduled[]
  /** Chats that were put off and come back today. */
  back: Conversation[]
}

/**
 * What the chats have for today. `shown` is what is in the inbox and `later` what was put off;
 * `tomorrow` is the start of the next day on this computer.
 */
export function todayOf(
  data: {
    shown: Conversation[]
    later: Conversation[]
    reminders: Reminder[]
    scheduled: Scheduled[]
  },
  now: number,
  tomorrow: number,
): TodayChats {
  const open = data.shown.filter((c) => !c.muted && !c.blocked)
  const wrote = (c: Conversation): number =>
    c.lastMessage && !c.lastMessage.is_me ? c.lastMessage.timestamp : 0
  return {
    waiting: open
      .filter((c) => c.kind === 'dm' && wrote(c) > now - WAITING_DAYS * DAY)
      .sort((a, b) => wrote(b) - wrote(a)),
    mentioned: open.filter((c) => c.kind !== 'dm' && c.mentions > 0),
    reminders: data.reminders.filter((r) => r.at < tomorrow).sort((a, b) => a.at - b.at),
    going: data.scheduled
      .filter((m) => m.error || m.send_at < tomorrow)
      .sort((a, b) => Number(!!b.error) - Number(!!a.error) || a.send_at - b.send_at),
    back: data.later
      .filter((c) => c.snoozedUntil !== null && c.snoozedUntil < tomorrow)
      .sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0)),
  }
}

export const nothingIn = (t: TodayChats): boolean =>
  t.waiting.length + t.mentioned.length + t.reminders.length + t.going.length + t.back.length === 0
