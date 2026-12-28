import { Moon, Sun } from 'lucide-react'
import type { ReactNode } from 'react'
import type { TalkStats, YearStats, YearStory } from '@/api/types'
import { t, tx } from '@/lib/i18n'
import {
  atNight,
  dayText,
  lengthText,
  longestStreak,
  num,
  replyText,
  share,
  topIndex,
} from '@/lib/stats'
import {
  BOOK_WORDS,
  WORDS_A_MINUTE,
  capital,
  clock,
  dateText,
  decimal,
  growth,
  hoursOf,
  momentText,
  mostOnTop,
  openers,
  quietHours,
  telling,
  titleName,
  titleText,
  typingHours,
  waiters,
  weekdayName,
} from '@/lib/story'
import { HourBars, MonthBars, SplitBar } from './Charts'
import {
  Books,
  Compared,
  Face,
  Faces,
  Habits,
  Hundred,
  MonthLine,
  MonthTops,
  NetworkBars,
  Ranked,
  WeekGrid,
  Weeks,
  YearGrid,
  nameOf,
} from './WrappedArt'

export interface Slide {
  id: string
  /** Which colours it has, see stats.css. */
  look: string
  /** One sentence, with what it is about marked. */
  line: ReactNode
  art?: ReactNode
  rest?: ReactNode
}

/** A number stays on one line with the word after it. */
const hit = (what: string | number): ReactNode => <em>{String(what).replace(' ', '\u00a0')}</em>
const name = (p: Parameters<typeof nameOf>[0]): ReactNode => (
  <em>
    <bdi>{nameOf(p)}</bdi>
  </em>
)
const ranked = (list: TalkStats[]): { talk: TalkStats; count: number }[] =>
  list.map((talk) => ({ talk, count: talk.total }))

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A silence is one from here on. Shorter is a night. */
const LEAST_SILENCE = DAY

/**
 * The steps of a year. One tells one thing, and is left out when there is too little to say it.
 * Without a story (an older Atrium on the computer) it tells what the plain numbers know.
 */
export function slidesOf(s: YearStats, story: YearStory | null): Slide[] {
  return [
    ...amounts(s, story),
    ...(story ? circle(s, story) : []),
    ...rhythm(s, story),
    ...(story ? turns(story) : []),
    ...between(s, story),
    ...voice(s, story),
    ...(story ? self(story) : []),
  ]
}

/** How much, where, and with whom. */
function amounts(s: YearStats, story: YearStory | null): Slide[] {
  const { all, people } = s
  const out: Slide[] = []
  const more = story?.before ? growth(all.total, story.before.total) : null
  out.push({
    id: 'total',
    look: 'teal',
    line:
      s.year === 0
        ? tx('{0} messages in all these years.', hit(num(all.total)))
        : tx('{0} messages in {1}.', hit(num(all.total)), s.year),
    art:
      story && s.year > 0 ? (
        <YearGrid year={s.year} days={story.days} />
      ) : (
        <MonthBars months={all.months} />
      ),
    rest: (
      <>
        <p>{t('With {0} people and in {1} groups.', num(s.people_count), num(s.group_count))}</p>
        {more !== null && (
          <p>
            {more > 0
              ? t('That is {0}% more than in the same time a year earlier.', num(more))
              : t('That is {0}% less than in the same time a year earlier.', num(-more))}
          </p>
        )}
        {all.busiest.count > 0 && (
          <p>
            {t(
              'Your busiest day was {0}, with {1}.',
              dayText(all.busiest.day),
              num(all.busiest.count),
            )}
          </p>
        )}
      </>
    ),
  })
  if (all.my_words >= 1000) {
    const hours = Math.round(typingHours(all.my_words))
    const books = all.my_words / BOOK_WORDS
    out.push({
      id: 'words',
      look: 'sand',
      line: tx('You wrote {0} words.', hit(num(all.my_words))),
      art: <Books words={all.my_words} />,
      rest: (
        <>
          {books >= 1.5 ? (
            <p>{t('That is about {0} novels.', num(Math.round(books)))}</p>
          ) : (
            books >= 0.7 && <p>{t('That is about one novel.')}</p>
          )}
          {hours >= 2 && (
            <p>
              {t('On a phone that takes {0} hours, at {1} words a minute.', hours, WORDS_A_MINUTE)}
            </p>
          )}
        </>
      ),
    })
  }
  const [main] = story?.networks ?? []
  if (story && main && story.networks.length >= 2) {
    out.push({
      id: 'networks',
      look: 'night',
      line: tx('You use {0} apps for this.', hit(story.networks.length)),
      art: <NetworkBars networks={story.networks} months={all.months} />,
      rest: <p>{t('The largest has {0}% of all messages.', share(main.total, all.total))}</p>,
    })
  }
  const first = people[0]
  if (first) {
    out.push({
      id: 'first',
      look: 'sun',
      line: tx('Nobody more than {0}.', name(first)),
      art: (
        <div className="wa-beside">
          <Face of={first} size={132} />
          <MonthLine months={first.months} />
        </div>
      ),
      rest: (
        <p>
          {t(
            '{0} messages. {1}% of them came from you.',
            num(first.total),
            share(first.mine, first.total),
          )}
        </p>
      ),
    })
  }
  if (people.length >= 3) {
    const half = story?.half ?? 0
    // Half of everything with half of everybody is nothing special.
    const few = half > 0 && half * 4 <= s.people_count
    out.push({
      id: 'half',
      look: 'plum',
      line: few
        ? half === 1
          ? tx('{0} makes up half of your messages.', hit(t('One person')))
          : tx('{0} make up half of your messages.', hit(t('{0} people', half)))
        : t('Your top five'),
      art: <Ranked list={ranked(people)} />,
      rest: few && (
        <p>{t('The other {0} share the other half.', num(Math.max(0, s.people_count - half)))}</p>
      ),
    })
  }
  return out
}

/** The people around you over the year. */
function circle(s: YearStats, story: YearStory): Slide[] {
  const out: Slide[] = []
  const most = mostOnTop(story.tops)
  if (most && story.tops.length >= 3) {
    out.push({
      id: 'tops',
      look: 'sky',
      line:
        most.people === 1
          ? tx('{0} was number one every month.', name(most.top.talk))
          : tx('{0} were your number one.', hit(t('{0} people', most.people))),
      art: <MonthTops tops={story.tops} />,
      rest: most.people > 1 && (
        <p>
          {most.months > 1
            ? t('{0} the most often, in {1} months.', nameOf(most.top.talk), most.months)
            : t('Every month somebody else.')}
        </p>
      ),
    })
  }
  if (story.new_count > 0) {
    out.push({
      id: 'new',
      look: 'mint',
      line:
        story.new_count === 1
          ? tx('{0} came into your life.', name(story.new_people[0]!.talk))
          : tx('{0} came into your chats.', hit(t('{0} new people', num(story.new_count)))),
      art: <Ranked list={story.new_people} />,
      rest: <p>{t('You had never written with them before.')}</p>,
    })
  }
  const shifts = [
    { id: 'closer', look: 'coral', shift: story.closer },
    { id: 'further', look: 'night', shift: story.further },
  ]
  for (const { id, look, shift } of shifts) {
    if (!shift) continue
    out.push({
      id,
      look,
      line:
        id === 'closer'
          ? tx('{0} came closer.', name(shift.talk))
          : tx('It got quieter with {0}.', name(shift.talk)),
      art: (
        <div className="wa-beside">
          <Face of={shift.talk} size={132} />
          <MonthLine months={shift.months} />
        </div>
      ),
      rest: (
        <p>
          {t(
            'From {0} messages in the first half of the year to {1} in the second.',
            num(shift.early),
            num(shift.late),
          )}
        </p>
      ),
    })
  }
  const { quiet } = story.groups
  if (quiet && share(quiet.mine, quiet.total) <= 10) {
    out.push({
      id: 'reader',
      look: 'sand',
      line: tx('In {0} you mostly read along.', name(quiet.talk)),
      art: <Hundred part={quiet.mine} total={quiet.total} />,
      rest: <p>{t('{0} messages, {1} of them yours.', num(quiet.total), num(quiet.mine))}</p>,
    })
  } else if (s.groups.length >= 3) {
    out.push({
      id: 'groups',
      look: 'sand',
      line: t('The loudest groups'),
      art: <Ranked list={ranked(s.groups)} />,
    })
  }
  return out
}

/** When you write, and who is there then. */
function rhythm(s: YearStats, story: YearStory | null): Slide[] {
  const out: Slide[] = []
  const hours = story ? hoursOf(story.week) : s.all.hours
  const top = topIndex(hours)
  const quiet = quietHours(hours)
  const night = atNight(s.all)
  if (top >= 0) {
    out.push({
      id: 'hours',
      look: 'teal',
      line: tx('{0} is your hour.', hit(clock(top))),
      art: story ? <WeekGrid week={story.week} /> : <HourBars hours={hours} />,
      rest: (
        <>
          {quiet && (
            <p>{t('Between {0} and {1} it is quiet.', clock(quiet.from), clock(quiet.to))}</p>
          )}
          {story?.night ? (
            <p>
              {t(
                'After midnight it is mostly {0}: {1} messages before five.',
                nameOf(story.night.talk),
                num(story.night.count),
              )}
            </p>
          ) : (
            night > 0 && <p>{t('And {0} messages between midnight and five.', num(night))}</p>
          )}
        </>
      ),
    })
  }
  if (!story) return out
  const { mornings, evenings, written_days: days, ritual, silence } = story
  if (evenings) {
    const same = mornings?.talk.key === evenings.talk.key
    out.push({
      id: 'edges',
      look: 'plum',
      line: same
        ? tx('Your day starts and ends with {0}.', name(evenings.talk))
        : tx('The last one you write before you sleep: {0}.', name(evenings.talk)),
      art: (
        <Faces
          list={[
            ...(mornings
              ? [
                  {
                    of: mornings.talk,
                    note: t('First on {0} days', num(mornings.count)),
                    icon: <Sun size={20} />,
                  },
                ]
              : []),
            {
              of: evenings.talk,
              note: t('Last on {0} days', num(evenings.count)),
              icon: <Moon size={20} />,
            },
          ]}
        />
      ),
      rest: <p>{t('Out of {0} days on which you wrote somebody.', num(days))}</p>,
    })
  }
  if (ritual) {
    out.push({
      id: 'ritual',
      look: 'sun',
      line: tx('You and {0} have a fixed moment.', name(ritual.talk)),
      art: (
        <div className="wa-beside">
          <Face of={ritual.talk} size={132} />
          <Weeks weeks={ritual.weeks} />
        </div>
      ),
      rest: (
        <p>
          {capital(
            t(
              '{0} after {1}: you wrote in {2} of {3} weeks.',
              weekdayName(ritual.weekday),
              clock(ritual.hour),
              ritual.count,
              ritual.weeks.length,
            ),
          )}
        </p>
      ),
    })
  }
  if (silence && silence.to - silence.from >= LEAST_SILENCE) {
    const length = silence.to - silence.from
    out.push({
      id: 'silence',
      look: 'night',
      line: tx(
        'You sent nothing for {0}.',
        hit(
          length >= 3 * DAY
            ? t('{0} days', Math.floor(length / DAY))
            : t('{0} hours', Math.floor(length / HOUR)),
        ),
      ),
      rest: (
        <p>
          {t(
            'From {0} to {1}. Your longest silence of the year.',
            momentText(silence.from),
            momentText(silence.to),
          )}
        </p>
      ),
    })
  }
  return out
}

/** The moments that stand out. */
function turns(story: YearStory): Slide[] {
  const out: Slide[] = []
  const talk = story.long_talk
  if (talk) {
    out.push({
      id: 'talk',
      look: 'coral',
      line: tx('{0} without a break.', hit(t('{0} messages', num(talk.count)))),
      art: (
        <div className="wa-beside">
          <Face of={talk.talk} size={132} />
          <SplitBar mine={talk.mine} total={talk.count} other={nameOf(talk.talk)} />
        </div>
      ),
      rest: (
        <p>
          {t(
            'With {0}, on {1}. It took {2}.',
            nameOf(talk.talk),
            dateText(talk.from),
            lengthText(talk.to - talk.from),
          )}
        </p>
      ),
    })
  }
  const { back } = story
  if (back) {
    out.push({
      id: 'back',
      look: 'mint',
      line: tx(
        'After {0} you and {1} were back.',
        hit(t('{0} days of silence', num(back.quiet_days))),
        <bdi>{nameOf(back.talk)}</bdi>,
      ),
      art: (
        <div className="wa-gap" aria-hidden="true">
          <i />
          <Face of={back.talk} size={112} />
          <b />
        </div>
      ),
      rest: <p>{t('Since {0} there were {1} messages.', dayText(back.day), num(back.count))}</p>,
    })
  }
  return out
}

/** What is different with each person. */
function between(s: YearStats, story: YearStory | null): Slide[] {
  const { all, people } = s
  const out: Slide[] = []
  if (story?.long && story.short) {
    const { long, short } = story
    out.push({
      id: 'lengths',
      look: 'sky',
      line: tx('You write to {0} in a different way.', name(long.talk)),
      art: (
        <Compared
          rows={[long, short].map((p, i) => ({
            key: p.talk.key,
            label: <bdi>{nameOf(p.talk)}</bdi>,
            value: p.words,
            text: t('{0} words', decimal(p.words)),
            dim: i === 1,
          }))}
        />
      ),
      rest: (
        <p>
          {t(
            'Your messages there are {0} times as long as those to {1}.',
            decimal(long.words / short.words),
            nameOf(short.talk),
          )}
        </p>
      ),
    })
  }
  if (all.my_reply > 0) {
    const pair = waiters(people)
    out.push({
      id: 'reply',
      look: 'sand',
      line: tx('You usually answer in {0}.', hit(replyText(all.my_reply))),
      art: pair && (
        <Compared
          rows={pair.map((p, i) => ({
            key: p.key,
            label: <bdi>{nameOf(p)}</bdi>,
            value: p.my_reply,
            text: replyText(p.my_reply),
            dim: i === 0,
          }))}
        />
      ),
      rest: (
        <>
          {pair && (
            <p>
              {t('{0} hears from you first, {1} waits longest.', nameOf(pair[0]), nameOf(pair[1]))}
            </p>
          )}
          {all.their_reply > 0 && (
            <p>{t('You wait {0} for the others.', replyText(all.their_reply))}</p>
          )}
        </>
      ),
    })
  }
  const { you, they } = openers(people)
  const starter = they ?? you
  if (starter) {
    const ends = story?.habits.find((h) => h.name === 'ends')
    out.push({
      id: 'starts',
      look: 'plum',
      line: they
        ? tx('{0} almost always writes first.', name(they))
        : tx('You almost always write {0} first.', name(starter)),
      art: (
        <Compared
          rows={[they, you].flatMap((p) =>
            p
              ? [
                  {
                    key: `${p.key}-they`,
                    label: <bdi>{nameOf(p)}</bdi>,
                    value: p.starts - p.my_starts,
                    text: num(p.starts - p.my_starts),
                  },
                  {
                    key: `${p.key}-you`,
                    label: t('You'),
                    value: p.my_starts,
                    text: num(p.my_starts),
                    dim: true,
                  },
                ]
              : [],
          )}
        />
      ),
      rest: (
        <>
          <p>{t('Counted are talks after six quiet hours.')}</p>
          {ends && (
            <p>{t('You have the last word in {0}% of them.', Math.round(ends.mine * 100))}</p>
          )}
        </>
      ),
    })
  }
  const streak = longestStreak(people)
  if (streak) {
    out.push({
      id: 'streak',
      look: 'sun',
      line: tx(
        '{0} in a row with {1}.',
        hit(t('{0} days', num(streak.streak.count))),
        <bdi>{nameOf(streak)}</bdi>,
      ),
      art: <Faces list={[{ of: streak, note: t('from {0}', dayText(streak.streak.day)) }]} />,
    })
  }
  return out
}

/** How you write: laughs, emoji, voice and words. */
function voice(s: YearStats, story: YearStory | null): Slide[] {
  const { all } = s
  const out: Slide[] = []
  const who = story?.laughs.who
  if (story && who) {
    out.push({
      id: 'laughs',
      look: 'coral',
      line: tx('{0} makes you laugh most.', name(who.talk)),
      art: (
        <Faces
          list={[{ of: who.talk, note: t('{0} times', num(who.count)), icon: <span>😂</span> }]}
        />
      ),
      rest: (
        <p>
          {t(
            'You laughed in {0} messages, the others in {1}.',
            num(story.laughs.mine),
            num(story.laughs.theirs),
          )}
        </p>
      ),
    })
  }
  if (all.my_emojis.length >= 3) {
    const r = story?.reactions
    out.push({
      id: 'emoji',
      look: 'teal',
      line: t('You in five emoji'),
      art: (
        <ol className="wr-emoji">
          {all.my_emojis.slice(0, 5).map((e) => (
            <li key={e.name}>
              <span>{e.name}</span>
              <small>{num(e.count)}</small>
            </li>
          ))}
        </ol>
      ),
      rest: r && r.given + r.got > 0 && (
        <>
          <p>{t('You gave {0} reactions and got {1}.', num(r.given), num(r.got))}</p>
          {r.fan && <p>{t('{0} gave you the most.', nameOf(r.fan.talk))}</p>}
        </>
      ),
    })
  }
  const best = story?.reactions.best
  if (best) {
    out.push({
      id: 'liked',
      look: 'sun',
      line: tx('This got {0}.', hit(t('{0} reactions', num(best.count)))),
      art: <blockquote dir="auto">{best.text || t('A photo or file')}</blockquote>,
      rest: <p>{t('In {0}, on {1}.', nameOf(best.talk), dateText(best.at))}</p>,
    })
  }
  if (all.voice_ms >= HOUR / 2) {
    out.push({
      id: 'voice',
      look: 'night',
      line: tx(
        '{0} of voice messages.',
        hit(
          all.voice_ms >= 10 * HOUR
            ? t('{0} hours', num(Math.round(all.voice_ms / HOUR)))
            : lengthText(all.voice_ms),
        ),
      ),
      rest: <p>{t('{0} of them, from you and from others.', num(all.voice))}</p>,
    })
  }
  const [word, ...others] = story?.words ?? []
  if (word) {
    out.push({
      id: 'word',
      look: 'plum',
      line: tx('Your word is {0}.', hit(`“${word.word}”`)),
      art: others.length > 0 && (
        <Compared
          rows={[word, ...others].map((w, i) => ({
            key: w.word,
            label: w.word,
            value: w.times,
            text: t('{0} times', decimal(w.times)),
            dim: i > 0,
          }))}
        />
      ),
      rest: (
        <p>
          {t(
            'You wrote it {0} times. That is {1} times as often as the people you write with.',
            num(word.count),
            decimal(word.times),
          )}
        </p>
      ),
    })
  }
  const lent = story?.borrowed
  if (lent) {
    out.push({
      id: 'borrowed',
      look: 'mint',
      line: tx('{0} wrote {1} long before you did.', name(lent.talk), hit(`“${lent.word}”`)),
      art: <Faces list={[{ of: lent.talk, note: t('{0} times', num(lent.before)) }]} />,
      rest: (
        <p>
          {t('You first used it on {0}, and {1} times in all.', dayText(lent.day), num(lent.count))}
        </p>
      ),
    })
  }
  return out
}

/** What tells you from the people you write with, and the title that comes with it. */
function self(story: YearStory): Slide[] {
  if (story.habits.length === 0) return []
  const list = telling(story.habits)
  return [
    {
      id: 'title',
      look: 'sky',
      line: <em>{titleText(titleName(story.habits))}</em>,
      art: <Habits list={(list.length > 0 ? list : story.habits).slice(0, 3)} />,
      rest: (
        <p>
          {list.length > 0
            ? t('This is where you differ most from the people you write with.')
            : t('You write much like the people you write with.')}
        </p>
      ),
    },
  ]
}
