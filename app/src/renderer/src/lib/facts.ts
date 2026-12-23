import { parseWhen } from './when'

/** Things in a message you can use at once: a phone number, an address, an IBAN, a moment. */
export type Fact =
  | { type: 'phone' | 'email' | 'iban'; start: number; end: number; value: string }
  | { type: 'when'; start: number; end: number; at: number }

const EMAIL = /[\p{L}\d._%+-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.\p{L}{2,}/gu
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z\d]{4}){2,7}(?: ?[A-Z\d]{1,3})?\b/g
const PHONE =
  /(?<![\p{L}\d/.,:-])(?:\+|00|0(?=[1-9]))\d(?:[ -]?\(?\d\)?){7,13}(?![\p{L}\d/:]|[.,-]\d)/gu

const DAY =
  '(?:(?:day after )?tomorrow|today|tonight|heute(?: abend)?|übermorgen|morgen früh|vandaag|vanavond|overmorgen|morgen ?(?:ochtend|avond|abend)?|' +
  '(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:maan|dins|woens|donder|vrij|zater|zon)dag ?(?:ochtend|avond)?|' +
  '(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|' +
  '\\d{1,2}\\.? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|maart|mrt|mei|okt|märz|mai|dez)[a-z]*)'
const CLOCK =
  '(?:\\d{1,2}[:.]\\d{2}(?: ?(?:uur|uhr|u|am|pm)\\b)?|\\d{1,2} ?(?:uur|uhr|u|am|pm)\\b|hal[fb] \\d{1,2}\\b)'
const WHEN = new RegExp(`(?<![\\p{L}\\d])${DAY},? (?:at |om |um |@ ?)?${CLOCK}`, 'giu')

/** The check digits, so an order number is not taken for an account. */
export function isIban(value: string): boolean {
  const plain = value.replace(/ /g, '')
  if (plain.length < 15 || plain.length > 34) return false
  let rest = 0
  for (const c of plain.slice(4) + plain.slice(0, 4))
    rest = Number(`${rest}${parseInt(c, 36)}`) % 97
  return rest === 1
}

/** In the order of the text, without overlap. `at` is when it was said: "tomorrow" counts from there. */
export function factsIn(text: string, at: number, now: number): Fact[] {
  if (!/[\d@]/.test(text)) return [] // most messages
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
  each(WHEN, (value, start, end) => {
    const moment = parseWhen(value.replace('@', ' at '), at)
    if (moment && moment > now) add({ type: 'when', start, end, at: moment })
  })
  each(PHONE, (value, start, end) => {
    const digits = value.replace(/\D/g, '').length
    if (digits >= 9 && digits <= 15) add({ type: 'phone', start, end, value: value.trim() })
  })
  return found.sort((a, b) => a.start - b.start)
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
