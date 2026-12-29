import { factsIn, type When } from './facts'

/** What somebody typed as the name of an event, with when and where it is taken out. */
export interface TypedEvent {
  title: string
  when: When
  place?: string
}

/** Words that stand between a name and a time: "Lunch on Friday", "Lunch op vrijdag". */
const JOINS = /[\s,]+(?:on|at|op|om|am|um|den|the)?[\s,]*$/i
const PLACE = /(?:^|\s)@\s?(\p{L}[^@]*)$/u

/**
 * Reads "Lunch with Noor Friday 12:30-13:30 @ Utrecht". Null when there is no day or time in it, or
 * nothing but that.
 */
export function readTyped(text: string, now: number): TypedEvent | null {
  const when = factsIn(text, now, now).find((f) => f.type === 'when')
  if (!when) return null
  const before = text.slice(0, when.start).replace(JOINS, '')
  let rest = `${before} ${text.slice(when.end)}`.replace(/\s+/g, ' ').trim()
  const place = PLACE.exec(rest)?.[1]?.trim()
  if (place) rest = rest.replace(PLACE, '')
  const title = rest.replace(/^[\s,–-]+|[\s,–-]+$/g, '')
  return title ? { title, when, place } : null
}
