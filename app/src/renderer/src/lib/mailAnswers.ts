import type { MailAddress, MailMessage } from '@/api/mail'
import type { MailDraft } from './mailDrafts'

/** Answers that the person's own AI service wrote ahead. They wait here until somebody reads them. */

const MACHINE =
  /^(no|do.?not|geen|niet).?(reply|answer|antwoord\w*|beantwoorden)|^(mailer-daemon|postmaster|bounces?|notifications?|notificaties|alerts?|automated?|newsletter|nieuwsbrief)\b/i

/** Whether a person seems to wait for an answer. Newsletters and machines do not. */
export const mayWantAnswer = (m: MailMessage, own: ReadonlySet<string>): boolean =>
  !m.web &&
  !m.list &&
  !m.answered &&
  !MACHINE.test(m.from.email) &&
  !own.has(m.from.email.toLowerCase())

/**
 * Takes out the tags that keep a mail or chat apart from the instructions for the AI. Removing one
 * can make another of what was around it, as in "</ma</mail>il>", so it goes on until there are none.
 */
export function withoutTags(text: string): string {
  let before: string
  do {
    before = text
    text = text.replace(/<\/?(style|mail|chat|message|draft)>/gi, '')
  } while (text !== before)
  return text
}

/** What the AI says when a mail needs no answer. */
export const NO_ANSWER = 'NO_ANSWER_NEEDED'

/** The text of an answer, or null when there is nothing to answer. */
export function readAnswer(raw: string): string | null {
  const text = raw
    .trim()
    .replace(/^```\w*\n([^]*?)\n?```$/, '$1')
    .trim()
  return !text || text.includes(NO_ANSWER) ? null : text
}

const GAP = /\[(?!image:)[^\][\n]{1,80}\](?!\()/

/** The first place where the AI did not know something: "[which day]". */
export function firstGap(text: string): { start: number; end: number } | null {
  const m = GAP.exec(text)
  return m ? { start: m.index, end: m.index + m[0].length } : null
}

/** The text in parts, so that the gaps can be marked. */
export const gapParts = (text: string): { text: string; gap: boolean }[] =>
  text
    .split(new RegExp(`(${GAP.source})`))
    .filter(Boolean)
    .map((part) => ({ text: part, gap: GAP.test(part) }))

/** What an answer was made from, to show it beside the answer. */
export interface AnswerSource {
  at: number
  from: MailAddress
  date: number
  subject: string
  snippet: string
  /** Something is odd about the sender or a link, so it is not sent without opening it. */
  careful?: boolean
  /** Somebody worked on it, so from here on it is a draft of their own. */
  edited?: boolean
}

export const isReadyAnswer = (d: MailDraft): boolean =>
  !!d.ai && !d.ai.edited && d.state === 'writing'
