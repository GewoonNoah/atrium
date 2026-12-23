import { describe, expect, it } from 'vitest'
import type { Chat, MessagePreview, Reminder, Scheduled } from '@/api/types'
import { chat } from '@/testing/fixtures'
import { buildConversations } from './merge'
import { nothingIn, todayOf } from './today'

const DAY = 86_400_000
const now = 100 * DAY
const tomorrow = now + DAY / 2

const from = (id: string, is_me: boolean, ago: number, patch: Partial<Chat> = {}): Chat =>
  chat(id, {
    last_message: { sender_name: 'X', is_me, text: 'hi', timestamp: now - ago } as MessagePreview,
    ...patch,
  })
const list = (...chats: Chat[]) => buildConversations(chats, {}, now)
const none = { shown: [], later: [], reminders: [], scheduled: [] }

describe('todayOf', () => {
  it('lists who waits for an answer, the newest first', () => {
    const shown = list(
      from('old', false, 20 * DAY),
      from('first', false, 2 * DAY),
      from('second', false, DAY),
      from('mine', true, 10),
      from('muted', false, 10, { muted_until: -1 }),
      from('group', false, 10, { kind: 'group' }),
      from('named', false, 10, { kind: 'group', mentions: 1 }),
    )
    const t = todayOf({ ...none, shown }, now, tomorrow)
    expect(t.waiting.map((c) => c.chatIds[0])).toEqual(['second', 'first'])
    expect(t.mentioned.map((c) => c.chatIds[0])).toEqual(['named'])
  })

  it('takes what is planned for today, and what went wrong before', () => {
    const reminder = (id: string, at: number) => ({ id, at }) as Reminder
    const plan = (id: string, send_at: number, error?: string) =>
      ({ id, send_at, error }) as Scheduled
    const t = todayOf(
      {
        ...none,
        later: list(
          from('today', false, 0, { snoozed_until: now + 5 }),
          from('next', false, 0, { snoozed_until: tomorrow + 5 }),
        ),
        reminders: [
          reminder('late', now + 9),
          reminder('next', tomorrow),
          reminder('due', now - 9),
        ],
        scheduled: [
          plan('today', now + 5),
          plan('next', tomorrow),
          plan('failed', now - DAY, 'no'),
        ],
      },
      now,
      tomorrow,
    )
    expect(t.reminders.map((r) => r.id)).toEqual(['due', 'late'])
    expect(t.going.map((m) => m.id)).toEqual(['failed', 'today'])
    expect(t.back.map((c) => c.chatIds[0])).toEqual(['today'])
    expect(nothingIn(t)).toBe(false)
    expect(nothingIn(todayOf(none, now, tomorrow))).toBe(true)
  })
})
