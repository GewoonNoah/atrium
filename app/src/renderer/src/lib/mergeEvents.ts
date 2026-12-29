import type { CalendarDraft, CalendarItem } from '@/api/calendar'
import { byTime } from './agenda'

/**
 * The same event in more calendars, shown as one. That is only how Atrium shows it: every calendar
 * keeps its own copy, and a change goes to each of them.
 *
 * A choice is per title and calendar, so that a series asks once, or per calendar for every title.
 * The titles are hashed: the choices sync with the settings and the events do not.
 */
export type MergeChoices = Record<string, string>
type Choice = 'merge' | 'keep'

/** The settings that sync have room for 200 names. */
const MOST = 200

/** 53 bits, which is enough to tell the titles of one person apart (cyrb53). */
export function hash(text: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

const plain = (title: string): string => title.trim().toLowerCase()
const titleKey = (e: CalendarItem): string => `t${hash(`${plain(e.title)}\n${e.calendar_id}`)}`
const calendarKey = (e: CalendarItem): string => `*${hash(e.calendar_id)}`

const choiceFor = (e: CalendarItem, choices: MergeChoices): string | undefined =>
  choices[titleKey(e)] ?? choices[calendarKey(e)]

/** The same title, start and end. What has no title is never the same. */
function groupsOf(events: readonly CalendarItem[]): CalendarItem[][] {
  const out = new Map<string, CalendarItem[]>()
  for (const e of events) {
    const title = plain(e.title)
    if (!title) continue
    const when = e.day ? `${e.day} ${e.last_day || e.day}` : `${e.start} ${e.end}`
    const key = `${when}\n${title}`
    const group = out.get(key)
    if (group) group.push(e)
    else out.set(key, [e])
  }
  return [...out.values()].filter((g) => g.length > 1)
}

/** What each copy knows, in one. The first that can be changed gives the calendar and the color. */
function joined(copies: CalendarItem[]): CalendarItem {
  const lead = copies.find((e) => e.can_edit) ?? copies[0]!
  const all = [lead, ...copies.filter((e) => e !== lead)]
  const first = <K extends keyof CalendarItem>(name: K): CalendarItem[K] | undefined =>
    all.find((e) => e[name])?.[name]
  // One calendar can know who is invited where another one only has a number.
  const people = all.map((e) => e.people ?? []).sort((a, b) => b.length - a.length)[0]
  const saving = all.some((e) => e.saving)
  return {
    ...lead,
    place: first('place'),
    link: first('link'),
    notes: first('notes'),
    people: people?.length ? people : undefined,
    answer: first('answer'),
    answers_hidden: first('answers_hidden'),
    alerts: [...new Set(all.flatMap((e) => e.alerts ?? []))].sort((a, b) => a - b),
    rule: first('rule'),
    tags: [...new Set(all.flatMap((e) => e.tags ?? []))],
    page: first('page'),
    task: first('task'),
    also_in: [...new Set(all.flatMap((e) => e.also_in ?? []))],
    created: first('created'),
    changed: Math.max(...all.map((e) => e.changed ?? 0)) || undefined,
    guests: Math.max(...all.map((e) => e.guests ?? 0)),
    repeats: all.some((e) => e.repeats),
    can_edit: !saving && all.some((e) => e.can_edit),
    saving,
    merged: all,
  }
}

/** Makes one of the events that somebody chose to merge. */
export function mergeEvents(events: CalendarItem[], choices: MergeChoices): CalendarItem[] {
  const gone = new Set<CalendarItem>()
  const made: CalendarItem[] = []
  for (const group of groupsOf(events)) {
    const copies = group.filter((e) => choiceFor(e, choices) === 'merge')
    if (copies.length < 2) continue
    copies.forEach((e) => gone.add(e))
    made.push(joined(copies))
  }
  return made.length ? [...events.filter((e) => !gone.has(e)), ...made].sort(byTime) : events
}

/** The events as they are in the calendars. */
export const copiesOf = (e: CalendarItem): CalendarItem[] => e.merged ?? [e]

/** What is there more than once and nobody chose about yet, a title once. Takes merged events. */
export function toAsk(events: readonly CalendarItem[], choices: MergeChoices): CalendarItem[][] {
  const out = new Map<string, CalendarItem[]>()
  for (const group of groupsOf(events)) {
    const copies = group.flatMap(copiesOf)
    // What is being saved can be there twice for a moment.
    if (copies.some((e) => e.saving) || copies.every((e) => choiceFor(e, choices))) continue
    const key = copies.map(titleKey).sort().join()
    if (!out.has(key)) out.set(key, copies)
  }
  return [...out.values()]
}

/** The others that are the same as this one, but stand apart. */
export function twinsOf(event: CalendarItem, events: readonly CalendarItem[]): CalendarItem[] {
  const group = groupsOf(events).find((g) => g.some((e) => e.id === event.id))
  return group?.filter((e) => e.id !== event.id).flatMap(copiesOf) ?? []
}

function put(choices: MergeChoices, keys: string[], choice: Choice): MergeChoices {
  const fresh = new Set(keys)
  const old = Object.entries(choices).filter(([key]) => !fresh.has(key))
  // The oldest title makes room; what counts for a whole calendar stays.
  let over = old.length + fresh.size - MOST
  const kept = old.filter(([key]) => key.startsWith('*') || over-- <= 0)
  return Object.fromEntries([...kept, ...[...fresh].map((key) => [key, choice] as const)])
}

/** Merges these, or keeps them apart, now and every next time. */
export const chooseFor = (
  choices: MergeChoices,
  copies: readonly CalendarItem[],
  choice: Choice,
): MergeChoices => put(choices, copies.map(titleKey), choice)

/** Merges everything that these calendars have the same. */
export function alwaysMerge(choices: MergeChoices, copies: readonly CalendarItem[]): MergeChoices {
  const titles = new Set(copies.map(titleKey))
  const rest = Object.fromEntries(Object.entries(choices).filter(([key]) => !titles.has(key)))
  return put(rest, copies.map(calendarKey), 'merge')
}

/** The change of a merged event for one of its copies. What was not changed stays as the copy has it. */
export function draftForCopy(
  copy: CalendarItem,
  shown: CalendarItem,
  draft: CalendarDraft,
): CalendarDraft {
  const pick = (name: 'title' | 'place' | 'link' | 'notes'): string =>
    (draft[name] ?? '') === (shown[name] ?? '') ? (copy[name] ?? '') : (draft[name] ?? '')
  return {
    ...draft,
    calendar_id: copy.calendar_id,
    title: pick('title'),
    place: pick('place'),
    link: pick('link'),
    notes: pick('notes'),
  }
}
