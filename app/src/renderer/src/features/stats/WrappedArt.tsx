import type { ReactNode } from 'react'
import type { Habit, Stats, TalkCount, TalkRef, YearStory } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { NetworkBadge } from '@/components/NetworkBadge'
import { displayName } from '@/lib/files'
import { t } from '@/lib/i18n'
import { networkInfo } from '@/lib/networks'
import { allMonths, dayText, monthText, num, replyText, share } from '@/lib/stats'
import {
  BOOK_WORDS,
  calendarOf,
  clock,
  decimal,
  habitText,
  monthLetter,
  networkShares,
  shade,
  shortMonth,
  weekdayLetters,
} from '@/lib/story'
import { useStore } from '@/store'

type Named = Pick<TalkRef, 'key' | 'title' | 'avatar_url'>

export const nameOf = (p: Named): string => displayName(p.title) || t('Unnamed chat')

export function Face({ of: p, size }: { of: Named; size: number }) {
  return <Avatar name={p.title} seed={p.key} url={p.avatar_url} size={size} />
}

/** "Jan", or only "J" on a phone. */
function MonthMark({ month }: { month: string }) {
  return (
    <small aria-hidden="true">
      <span className="wa-wide">{shortMonth(month)}</span>
      <span className="wa-narrow">{monthLetter(month)}</span>
    </small>
  )
}

/** A square for each day of the year, darker on busier days. */
export function YearGrid({ year, days }: { year: number; days: YearStory['days'] }) {
  const { weeks, most } = calendarOf(year, days)
  return (
    <div className="wa-year" role="img" aria-label={t('Messages on each day of {0}', year)}>
      {weeks.map((week, i) => (
        <div key={i} style={{ animationDelay: `${i * 18}ms` }}>
          {week.map((d, j) => (
            <i
              key={j}
              data-shade={d ? shade(d.count, most) : 'none'}
              title={d ? `${dayText(d.day)}: ${num(d.count)}` : undefined}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

/** When you write: a row for each weekday, a column for each hour. */
export function WeekGrid({ week }: { week: number[][] }) {
  const most = Math.max(1, ...week.flat())
  return (
    <div className="wa-week" role="img" aria-label="Your messages by weekday and hour">
      {week.map((hours, day) => (
        <div key={day}>
          <span>{weekdayLetters(day)}</span>
          {hours.map((n, hour) => (
            <i key={hour} data-shade={shade(n, most)} title={`${clock(hour)}: ${num(n)}`} />
          ))}
        </div>
      ))}
      <div className="wa-week-ends">
        <span />
        {[0, 6, 12, 18].map((hour) => (
          <small key={hour}>{clock(hour)}</small>
        ))}
      </div>
    </div>
  )
}

/** One spine for each novel you could have written; the last one is as full as it got. */
export function Books({ words }: { words: number }) {
  const books = words / BOOK_WORDS
  const shown = Math.min(24, Math.max(1, Math.ceil(books)))
  return (
    <div className="wa-books" aria-hidden="true">
      {Array.from({ length: shown }, (_, i) => (
        <i
          key={i}
          style={{
            height: `${78 + ((i * 37) % 23)}%`,
            ['--full' as string]: `${Math.min(1, books - i) * 100}%`,
            animationDelay: `${i * 45}ms`,
          }}
        />
      ))}
    </div>
  )
}

/** The networks as parts of each month. */
export function NetworkBars({
  networks,
  months,
}: {
  networks: YearStory['networks']
  months: Stats['months']
}) {
  const known = useStore((s) => s.networks)
  const shown = networks.slice(0, 5)
  const list = networkShares(shown, allMonths(months).slice(-24))
  return (
    <div className="wa-networks">
      <ul>
        {shown.map((n) => (
          <li key={n.network}>
            <NetworkBadge id={n.network} size={22} brand />
            {networkInfo(known, n.network).name} <b>{num(n.total)}</b>
          </li>
        ))}
      </ul>
      <ol aria-hidden="true">
        {list.map(({ month, shares }, i) => (
          <li key={month} style={{ animationDelay: `${i * 40}ms` }}>
            <span>
              {shares.map((part, j) => (
                <i
                  key={shown[j]!.network}
                  style={{
                    flexGrow: part,
                    background: networkInfo(known, shown[j]!.network).color,
                  }}
                />
              ))}
            </span>
            <MonthMark month={month} />
          </li>
        ))}
      </ol>
    </div>
  )
}

/** Who was number one, month by month. */
export function MonthTops({ tops }: { tops: YearStory['tops'] }) {
  return (
    <ol className="wa-tops">
      {tops.slice(-24).map(({ month, talk, count }, i) => (
        <li
          key={month}
          title={`${nameOf(talk)}: ${num(count)}`}
          style={{ animationDelay: `${i * 70}ms` }}
        >
          <Face of={talk} size={56} />
          <bdi className="truncate">{nameOf(talk)}</bdi>
          <small>{shortMonth(month)}</small>
        </li>
      ))}
    </ol>
  )
}

/** One or two people, with a line below each. */
export function Faces({ list }: { list: { of: Named; note: ReactNode; icon?: ReactNode }[] }) {
  return (
    <ul className="wa-faces">
      {list.map(({ of: p, note, icon }, i) => (
        <li key={i} style={{ animationDelay: `${i * 140}ms` }}>
          <span>
            <Face of={p} size={112} />
            {icon && <i aria-hidden="true">{icon}</i>}
          </span>
          <bdi className="truncate">{nameOf(p)}</bdi>
          <small>{note}</small>
        </li>
      ))}
    </ul>
  )
}

export function Ranked({ list }: { list: TalkCount[] }) {
  const most = list[0]?.count ?? 1
  return (
    <ol className="wa-rank">
      {list.slice(0, 5).map(({ talk, count }, i) => (
        <li key={talk.key} style={{ animationDelay: `${i * 80}ms` }}>
          <Face of={talk} size={44} />
          <span className="wa-rank-main">
            <bdi className="truncate">{nameOf(talk)}</bdi>
            <i style={{ width: `${(count / most) * 100}%` }} />
          </span>
          <b>{num(count)}</b>
        </li>
      ))}
    </ol>
  )
}

/** A dot for each week: filled when it happened. */
export function Weeks({ weeks }: { weeks: boolean[] }) {
  return (
    <div className="wa-dots" aria-hidden="true">
      {weeks.map((hit, i) => (
        <i key={i} data-on={hit} style={{ animationDelay: `${i * 22}ms` }} />
      ))}
    </div>
  )
}

/** Bars with a word and a number, such as how long two people wait. The longest fills the row. */
export function Compared({
  rows,
}: {
  rows: { key: string; label: ReactNode; value: number; text: string; dim?: boolean }[]
}) {
  const most = Math.max(...rows.map((r) => r.value), Number.EPSILON)
  return (
    <ul className="wa-bars">
      {rows.map((r, i) => (
        <li key={r.key} data-dim={r.dim} style={{ animationDelay: `${i * 90}ms` }}>
          <span className="truncate">{r.label}</span>
          <span>
            <i style={{ ['--part' as string]: Math.max(0.01, r.value / most) }} />
            <b>{r.text}</b>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Your part of the messages of a group, as squares out of a hundred. */
export function Hundred({ part, total }: { part: number; total: number }) {
  // At least one square once you wrote something: none would say that you never did.
  const mine = part > 0 ? Math.max(1, share(part, total)) : 0
  return (
    <div className="wa-hundred" aria-hidden="true">
      {Array.from({ length: 100 }, (_, i) => (
        <i key={i} data-on={i < mine} />
      ))}
    </div>
  )
}

export function MonthLine({ months }: { months: Stats['months'] }) {
  const list = allMonths(months).slice(-12)
  const most = Math.max(1, ...list.map((m) => m.total))
  return (
    <ol className="wa-months">
      {list.map((m, i) => (
        <li key={m.month} aria-label={`${monthText(m.month)}: ${num(m.total)}`}>
          <span>
            <i style={{ height: `${(m.total / most) * 100}%`, animationDelay: `${i * 45}ms` }} />
          </span>
          <MonthMark month={m.month} />
        </li>
      ))}
    </ol>
  )
}

const habitValue = (h: Habit, n: number): string =>
  h.name === 'reply'
    ? replyText(n)
    : h.name === 'words'
      ? decimal(n)
      : `${decimal(Math.round(n * 1000) / 10)}%`

/** You beside the people you write with. */
export function Habits({ list }: { list: Habit[] }) {
  return (
    <div className="wa-habits">
      {list.map((h) => (
        <section key={h.name}>
          <h3>{habitText(h.name)}</h3>
          <Compared
            rows={[
              { key: 'me', label: t('You'), value: h.mine, text: habitValue(h, h.mine) },
              {
                key: 'they',
                label: t('The others'),
                value: h.others,
                text: habitValue(h, h.others),
                dim: true,
              },
            ]}
          />
        </section>
      ))}
    </div>
  )
}
