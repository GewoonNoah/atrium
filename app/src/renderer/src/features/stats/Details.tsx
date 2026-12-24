import type { ReactNode } from 'react'
import type { Stats } from '@/api/types'
import { t } from '@/lib/i18n'
import { atLeast, dayText, lengthText, num, replyText } from '@/lib/stats'
import { formatMoment } from '@/lib/time'
import { HourBars, MonthBars, SplitBar } from './Charts'

/** Everything the messages of one conversation say. */
export function Details({
  stats: s,
  title,
  group,
}: {
  stats: Stats
  title: string
  group: boolean
}) {
  const first = new Date(s.first_at - new Date(s.first_at).getTimezoneOffset() * 60_000)
  const facts: [string, ReactNode][] = [
    ['First message here', dayText(first.toISOString().slice(0, 10))],
    ['Busiest day', `${dayText(s.busiest.day)} (${num(s.busiest.count)})`],
  ]
  if (s.streak.count > 1) facts.push(['Longest row of days', t('{0} days', num(s.streak.count))])
  if (!group && s.my_reply > 0) facts.push(['You answer in about', replyText(s.my_reply)])
  if (!group && s.their_reply > 0)
    facts.push([t('{0} answers in about', title), replyText(s.their_reply)])
  if (s.visits) {
    facts.push([t('{0} opened this chat', title), atLeast(s.visits)])
    if (s.visits_week) facts.push(['In the last 7 days', atLeast(s.visits_week)])
    if (s.last_visit) facts.push(['Last time', formatMoment(s.last_visit, Date.now())])
  }
  if (s.starts > 4)
    facts.push(['You start the talk', t('{0} of {1} times', num(s.my_starts), num(s.starts))])
  facts.push(['Words', t('{0}, of which you {1}', num(s.words), num(s.my_words))])
  if (s.photos + s.videos > 0) facts.push(['Photos and videos', num(s.photos + s.videos)])
  if (s.voice > 0) facts.push(['Voice messages', `${num(s.voice)} · ${lengthText(s.voice_ms)}`])
  if (s.typed) facts.push(['Typed, but sent nothing', num(s.typed)])
  if (s.emojis.length > 0)
    facts.push([
      'Emoji',
      <span key="e" className="facts-emoji">
        {s.emojis.slice(0, 5).map((e) => (
          <span key={e.name} title={num(e.count)}>
            {e.name}
          </span>
        ))}
      </span>,
    ])
  return (
    <div className="stat-details">
      <SplitBar mine={s.mine} total={s.total} other={group ? t('Others') : title} />
      <dl className="facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {!!s.visits && (
        <p className="stat-note">
          Opening the chat counts when somebody does something in it, such as reading something new,
          writing or reacting. A network says only once that a message was read, so opening the chat
          again to look does not show.
        </p>
      )}
      {group && s.people && s.people.length > 0 && (
        <ol className="stat-senders">
          {s.people.slice(0, 5).map((p) => (
            <li key={p.name}>
              <span className="truncate">{p.name}</span>
              <b>{num(p.count)}</b>
            </li>
          ))}
        </ol>
      )}
      <MonthBars months={s.months} />
      <HourBars hours={s.hours} />
    </div>
  )
}
