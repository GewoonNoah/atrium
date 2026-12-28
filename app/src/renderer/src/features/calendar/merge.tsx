import { Merge } from 'lucide-react'
import type { CalendarItem } from '@/api/calendar'
import { alwaysMerge, chooseFor, copiesOf, type MergeChoices } from '@/lib/mergeEvents'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { updatePrefs } from '../customize/actions'
import { eventWhen, titleOf } from './text'

/** Saves a choice about merging, with a way back. */
function choose(next: MergeChoices, said: string): void {
  const before = useStore.getState().prefs.calendarMerged
  updatePrefs({ calendarMerged: next })
  useStore.getState().showToast(said, { undo: () => updatePrefs({ calendarMerged: before }) })
}
const choices = (): MergeChoices => useStore.getState().prefs.calendarMerged

export const mergeThese = (copies: CalendarItem[]): void =>
  choose(chooseFor(choices(), copies, 'merge'), 'Merged into one event')
export const keepApart = (copies: CalendarItem[]): void =>
  choose(chooseFor(choices(), copies, 'keep'), 'These events stay apart')
const mergeAlways = (copies: CalendarItem[]): void =>
  choose(alwaysMerge(choices(), copies), 'The same events in these calendars are now merged')
export const forgetChoices = (): void => choose({}, 'Atrium asks again about the same events')

/** The names of the calendars that an event is in: "Work, Private". */
export function useCalendarNames(): (e: CalendarItem) => string {
  const calendars = useCalendar((s) => s.overview?.calendars)
  return (e) =>
    [...new Set(copiesOf(e).map((c) => calendars?.find((o) => o.id === c.calendar_id)?.name))]
      .filter(Boolean)
      .join(', ')
}

/** Next to the title of an event that stands for more of them. */
export function MergedMark({ event, size = 11 }: { event: CalendarItem; size?: number }) {
  if (!event.merged) return null
  return <Merge className="cal-merged" size={size} aria-label="Merged" />
}

/** What an event says when the mouse is on it. */
export const hintOf = (e: CalendarItem): string =>
  [titleOf(e), eventWhen(e), e.place, e.merged && `Merged from ${e.merged.length} events`]
    .filter(Boolean)
    .join('\n')

/** Asks about the first event that is there more than once. */
export function MergeQuestion({ groups }: { groups: CalendarItem[][] }) {
  const names = useCalendarNames()
  const copies = groups[0]
  if (!copies) return null
  const event = copies[0]!
  const where = names({ ...event, merged: copies })
  return (
    <div className="cal-note cal-ask" role="region" aria-label="Merge the same events">
      <Merge size={16} aria-hidden="true" />
      <p>
        <b>{`Merge “${titleOf(event)}”?`}</b>{' '}
        <span>{`It is there ${copies.length} times at the same time: ${eventWhen(event)} (${where}).`}</span>
        {groups.length > 1 && <span> {`${groups.length - 1} more after this`}</span>}
      </p>
      <div>
        <button type="button" className="btn" onClick={() => keepApart(copies)}>
          Keep apart
        </button>
        <button
          type="button"
          className="btn"
          title="Everything with the same title and time in these calendars"
          onClick={() => mergeAlways(copies)}
        >
          Always merge
        </button>
        <button type="button" className="btn primary" onClick={() => mergeThese(copies)}>
          Merge
        </button>
      </div>
    </div>
  )
}
