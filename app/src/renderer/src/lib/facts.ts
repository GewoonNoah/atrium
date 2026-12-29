import { addDays, startOfDay } from './time'
import { parseWhen } from './when'

/** Things in a message you can use at once: a phone number, an address, an IBAN, an IP address, a moment. */
export type Fact =
  { type: 'phone' | 'email' | 'iban' | 'ip'; start: number; end: number; value: string } | When

/** A day or a moment that somebody named. */
export interface When {
  type: 'when'
  start: number
  end: number
  at: number
  /** Only a day was named: `at` is when that starts. */
  day?: boolean
  /** The day after the last one, or the end of the moment, when that was said too. */
  until?: number
  /** Named by date, and not only as "Friday" or "tomorrow". */
  dated?: boolean
}

const EMAIL = /[\p{L}\d._%+-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.\p{L}{2,}/gu
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z\d]{4}){2,7}(?: ?[A-Z\d]{1,3})?\b/g
const PHONE =
  /(?<![\p{L}\d/.,:-])(?:\+|00|0(?=[1-9]))\d(?:[ -]?\(?\d\)?){7,13}(?![\p{L}\d/:]|[.,-]\d)/gu
/** With the size of the network behind it, when that is there: 10.0.0.0/24. */
const IP = /(?<![\p{L}\d/.,:@-])(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?(?![\p{L}\d/]|[.,-]\d)/gu
/** Before four numbers that are something else. */
const NOT_IP =
  /(?:\bv|version|versie|release|build|firmware|section|chapter|paragraph|paragraaf|hoofdstuk|artikel|abschnitt|kapitel|§)[\s.:]*$/i

/** The first letters of a month are enough to know which one it is; "mrt" is the odd one out. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const SAME_MONTH: Record<string, string> = {
  maa: 'mar',
  mrt: 'mar',
  mär: 'mar',
  mei: 'may',
  mai: 'may',
  okt: 'oct',
  dez: 'dec',
}
const MONTH =
  '(?:jan(?:uari|uary|uar)?|feb(?:ruari|ruary|ruar)?|mar(?:ch)?|maart|mrt|märz|apr(?:il)?|may|mei|mai|' +
  'jun[ei]?|jul[yi]?|aug(?:ustus|ust)?|sept?(?:ember)?|o[ck]t(?:ober)?|nov(?:ember)?|de[cz](?:ember)?)'
const LONG_MONTH =
  '(?:january|february|march|april|may|june|july|august|september|october|november|december)'
const WEEKDAY =
  '(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:maan|dins|woens|donder|vrij|zater|zon)dag|' +
  '(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch)'
const SHORT_DAY = '(?:mon|tue|wed|thu|fri|sat|sun|ma|di|wo|do|vr|za|zo|mi|fr|sa|so)\\.?'
const TO = '(?:-|–|t\\/m|tot en met|tot|to|until|bis)'
const YEAR = '(?:,? (?<year>20\\d{2})(?![\\d:.]))?'
/** Without a year only 24/12: 24-12 is as often a score or an amount. "9/10" is one too. */
const NUMERIC =
  '(?<iso>20\\d{2}-\\d{2}-\\d{2})|(?<full>\\d{1,2}([-/.])\\d{1,2}\\k<sign>20\\d{2})|(?<slash>\\d{1,2}\\/(?:0[1-9]|1[12]))'.replace(
    '([-/.])',
    '(?<sign>[-/.])',
  )
const DATE =
  `(?:(?:${WEEKDAY}|${SHORT_DAY}),? )?(?:` +
  `(?:(?<first>\\d{1,2})\\.? ?${TO} ?)?(?<date>\\d{1,2})(?:\\.|st|nd|rd|th|e)?(?: of)? (?<month>${MONTH})(?![\\p{L}\\d])\\.?${YEAR}|` +
  `(?<month2>${LONG_MONTH}) (?<date2>\\d{1,2})(?:st|nd|rd|th)?(?![\\p{L}\\d:])${YEAR.replace('year', 'year2')}|${NUMERIC})`
const WORD =
  '(?:(?:day after )?tomorrow|today|tonight|heute(?: abend)?|übermorgen|morgen früh|vandaag|vanavond|overmorgen|morgen ?(?:ochtend|middag|avond|abend)?|' +
  `(?<week>(?:next week|volgende week|nächste woche) (?:on |op |am )?)?${WEEKDAY} ?(?:ochtend|middag|avond)?)`
const CLOCK =
  '(?:\\d{1,2}[:.]\\d{2}(?: ?(?:uur|uhr|u|am|pm)\\b)?|\\d{1,2} ?(?:uur|uhr|u|am|pm)\\b|hal[fb] \\d{1,2}\\b)'
const END = `(?: ?${TO} ?(?<end>\\d{1,2}(?:[:.]\\d{2}|(?= ?(?:uur|uhr|u|am|pm)\\b))(?: ?(?:uur|uhr|u|am|pm)\\b)?))?`
const WHEN = new RegExp(
  `(?<![\\p{L}\\d/.,:€$-])(?:${DATE}|${WORD})(?![\\p{L}\\d/]|[.:-]\\d)(?:,? (?:at |om |um |from |vanaf |van |von |ab |@ ?)?(?<clock>${CLOCK})${END})?`,
  'giu',
)
/** The time of a day that was not said, which is then the day of the message. */
const TODAY = new RegExp(
  `(?<![\\p{L}\\d])(?:at|om|um) (?<clock>\\d{1,2}:\\d{2})(?!\\d)${END}`,
  'giu',
)
/** Before a day that is over, or that comes back every week. */
const NOT_ONE =
  /(?:last|past|previous|every|each|vorige|afgelopen|verleden|elke|iedere|letzte[nrs]?|vergangene[nrs]?|jede[nrs]?)\s+$/i
const GREETING = /(?:^|goede|goeie|guten?|heute|am)\s*$/i
/** Most messages have none of these. */
const MAY_HAVE = /[\d@]|dag|day|tag|tomorrow|morgen|mittwoch/i
/** A date without a year that was a while ago is not one of next year. */
const FAR = 270

const monthOf = (name: string): number => {
  const key = name.toLowerCase().slice(0, 3)
  return MONTHS.indexOf(SAME_MONTH[key] ?? key)
}

function dayFrom(year: number | undefined, month: number, date: number, said: number) {
  const make = (y: number): number | null => {
    const d = new Date(y, month, date)
    return d.getMonth() === month && d.getDate() === date ? d.getTime() : null
  }
  if (year !== undefined) return make(year)
  const today = startOfDay(said)
  const own = make(new Date(said).getFullYear())
  if (own !== null && own >= today) return own
  const next = make(new Date(said).getFullYear() + 1)
  return next !== null && next < addDays(today, FAR) ? next : null
}

/** The day of a date in the text, and the first one of "12 to 15 January". */
function readDate(g: Record<string, string | undefined>, said: number): [number, number] | null {
  const numbers = (text: string): number[] => text.split(/[-/.]/).map(Number)
  let day: number | null
  if (g.iso) {
    const [y = 0, m = 0, d = 0] = numbers(g.iso)
    day = dayFrom(y, m - 1, d, said)
  } else if (g.full || g.slash) {
    const [d = 0, m = 0, y] = numbers(g.full ?? g.slash ?? '')
    day = dayFrom(y, m - 1, d, said)
  } else {
    const year = g.year ?? g.year2
    const month = monthOf(g.month ?? g.month2 ?? '')
    day = dayFrom(year ? Number(year) : undefined, month, Number(g.date ?? g.date2), said)
  }
  if (day === null) return null
  const first = Number(g.first)
  const last = new Date(day)
  if (!first || first >= last.getDate()) return [day, day]
  return [new Date(last.getFullYear(), last.getMonth(), first).getTime(), day]
}

/** A time on this day: "15:00", "3 pm", "half 4". */
function timeOn(day: number, clock: string): number | null {
  const at = parseWhen(`tomorrow at ${clock}`, startOfDay(Date.now()))
  if (at === null) return null
  const d = new Date(at)
  return new Date(day).setHours(d.getHours(), d.getMinutes(), 0, 0)
}

function readWhen(m: RegExpMatchArray, said: number): Omit<When, 'type' | 'start' | 'end'> | null {
  const g = m.groups ?? {}
  const { clock, end } = g
  const date = g.iso || g.full || g.slash || g.month || g.month2 ? readDate(g, said) : undefined
  if (date === null) return null
  let at: number | null
  if (date) at = clock ? timeOn(date[0], clock) : date[0]
  else {
    let text = m[0].slice(g.week?.length ?? 0)
    if (end) text = text.slice(0, text.lastIndexOf(clock ?? '') + (clock?.length ?? 0))
    text = text.replace('@', ' at ').replace(/(?:from|vanaf|van|von|ab) (?=\d|hal)/i, 'at ')
    text = text.replace(/middag/i, '')
    // A day without a time counts from the morning, also when it was said in the evening.
    if (!clock && /^(?:today|tonight|heute|vandaag|vanavond)/i.test(text)) return null
    at = parseWhen(text, clock ? said : startOfDay(said))
    if (at !== null && g.week) {
      const monday = (t: number): number =>
        addDays(startOfDay(t), -((new Date(t).getDay() + 6) % 7))
      if (monday(at) === monday(said)) at = addDays(at, 7)
    }
    if (at !== null && !clock) at = startOfDay(at)
  }
  if (at === null) return null
  const dated = !!date || undefined
  if (!clock)
    return {
      at,
      day: true,
      dated,
      until: date && date[1] > date[0] ? addDays(date[1], 1) : undefined,
    }
  const until = end ? timeOn(at, end) : null
  return { at, dated, until: until !== null && until > at ? until : undefined }
}

/** The check digits, so an order number is not taken for an account. */
export function isIban(value: string): boolean {
  const plain = value.replace(/ /g, '')
  if (plain.length < 15 || plain.length > 34) return false
  let rest = 0
  for (const c of plain.slice(4) + plain.slice(0, 4))
    rest = Number(`${rest}${parseInt(c, 36)}`) % 97
  return rest === 1
}

/** 1.2.3.4 is more often a chapter than a computer, so small numbers only count when all are the same. */
function isIp(value: string): boolean {
  const [address = '', size] = value.split('/')
  const parts = address.split('.')
  return (
    parts.every((p) => Number(p) <= 255 && !/^0\d/.test(p)) &&
    (size === undefined || Number(size) <= 32) &&
    (parts.some((p) => Number(p) >= 10) || new Set(parts).size === 1)
  )
}

/** In the order of the text, without overlap. `at` is when it was said: "tomorrow" counts from there. */
export function factsIn(text: string, at: number, now: number): Fact[] {
  if (!MAY_HAVE.test(text)) return []
  const found: Fact[] = []
  const add = (fact: Fact): void => {
    if (!found.some((f) => fact.start < f.end && f.start < fact.end)) found.push(fact)
  }
  const each = (
    pattern: RegExp,
    take: (value: string, start: number, end: number) => void,
  ): void => {
    for (const m of text.matchAll(pattern)) take(m[0], m.index, m.index + m[0].length)
  }
  each(EMAIL, (value, start, end) => add({ type: 'email', start, end, value }))
  each(IBAN, (value, start) => {
    // A word in capitals right behind it is not part of the number.
    let own = value
    while (!isIban(own) && own.includes(' ')) own = own.slice(0, own.lastIndexOf(' '))
    if (isIban(own))
      add({ type: 'iban', start, end: start + own.length, value: own.replace(/ /g, '') })
  })
  each(IP, (value, start, end) => {
    if (isIp(value) && !NOT_IP.test(text.slice(Math.max(0, start - 20), start)))
      add({ type: 'ip', start, end, value })
  })
  for (const pattern of [WHEN, TODAY])
    for (const m of text.matchAll(pattern)) {
      const before = text.slice(Math.max(0, m.index - 20), m.index)
      if (!/\d/.test(m[0]) && NOT_ONE.test(before)) continue
      // "Morgen!" is how a day begins, and not tomorrow.
      if (/^morgen ?$/i.test(m[0]) && GREETING.test(before)) continue
      const when = readWhen(m, at)
      if (!when || (when.until ?? (when.day ? addDays(when.at, 1) : when.at)) <= now) continue
      const said = m[0].replace(/[ .]+$/, '')
      add({ type: 'when', start: m.index, end: m.index + said.length, ...when })
    }
  each(PHONE, (value, start, end) => {
    const digits = value.replace(/\D/g, '').length
    if (digits >= 9 && digits <= 15) add({ type: 'phone', start, end, value: value.trim() })
  })
  return found.sort((a, b) => a.start - b.start)
}

/** The numbers in a text that you would copy, each once. An IBAN is in groups, to compare it. */
export function detailsIn(text: string, at: number): string[] {
  const out = new Map<string, string>()
  for (const f of factsIn(text, at, at)) {
    if (f.type === 'iban') out.set(f.value, f.value.replace(/(.{4})(?=.)/g, '$1 '))
    else if (f.type === 'ip') out.set(f.value, f.value)
    else if (f.type === 'phone') {
      // "06 1234 5678" and "+31 6 1234 5678" are one number, and the first one said is shown.
      const key = f.value.replace(/\D/g, '').slice(-8)
      if (!out.has(key)) out.set(key, f.value)
    }
  }
  return [...out.values()]
}

const ABOUT_CODE =
  /\b(?:code|pin|otp|passcode|verification|verificatie\w*|bevestigings\w*|beveiligings\w*|inlog\w*|toegangs\w*|bestätigungs\w*|sicherheits\w*|anmelde\w*|verifizierungs\w*|einmal\w*|tan)\b/i
const CODE = /(?<![\p{L}\d+/.,:€$-])(?:[A-Z]-)?(\d{3}[ -]\d{3}|\d{4,8})(?![\p{L}\d/:€%]|[.,-]\d)/gu

/** The code in a message such as "Your code is 123 456". Null when it is not that kind of message. */
export function codeIn(text: string): string | null {
  if (text.length > 400 || !ABOUT_CODE.test(text)) return null
  const plain = text.replace(/https?:\/\/\S+/g, ' ')
  const codes = [...plain.matchAll(CODE)].map((m) => m[1]!.replace(/[ -]/g, ''))
  const unique = [...new Set(codes)]
  return unique.length === 1 ? unique[0]! : null
}
