import type { MailAddress } from '@/api/mail'
import type { AnswerSource } from './mailAnswers'
import { ownWords } from './mailText'

/** A mail that is being written. It lives on this computer until it is sent or saved. */
export interface MailDraft {
  id: string
  mailboxId: string
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  text: string
  /** The mail as it is in the editor, with its formatting. Left out until it was open there. */
  html?: string
  /** There is one, but it still has to be read: it is too large to be with the text. */
  rich?: boolean
  /** What somebody wrote themselves, without the signature and the old mail. Goes with `html`. */
  words?: string
  /** The message this answers. */
  replyTo?: string
  /** For an answer from a web mailbox: the page answers everybody. */
  replyAll?: boolean
  /** The message whose files go along, and what those are called. */
  forward?: string
  forwardFiles?: string[]
  /** A draft on the server that this one takes the place of. */
  replaces?: string
  files: File[]
  /** Reminds you when nobody answers in so many days. */
  remindDays?: number
  /** The signature that was put in the text, to know what to change with another sender. */
  signature?: string
  /** They changed it for this mail. */
  signEdited?: boolean
  /** The mail in the outbox that this one changes, and which of its files stay. */
  planned?: {
    id: string
    rev: number
    at: number
    waiting: boolean
    /** An AI agent prepared it: it only goes out when somebody says so. */
    review?: boolean
    files: { name: string; size: number }[]
    keep: number[]
  }
  /** held: can still be taken back. sending: the core has it. */
  state: 'writing' | 'held' | 'sending'
  /** When a held mail goes out. */
  sendAt?: number
  problem?: string
  /** The AI service wrote this answer ahead; from which mail. */
  ai?: AnswerSource
  /** What it said when it was opened, to know whether something was written. */
  start: string
  at: number
}

export const MAIL_DRAFTS = 'atrium.mail.drafts'

export const draftText = (d: Pick<MailDraft, 'to' | 'cc' | 'bcc' | 'subject' | 'text'>): string =>
  JSON.stringify([d.to, d.cc, d.bcc, d.subject, d.text])

/** What somebody wrote themselves in a draft. */
export const draftWords = (d: Pick<MailDraft, 'text' | 'words' | 'signature'>): string =>
  d.words ?? ownWords(d.text, d.signature).words

/** Nothing would be lost by throwing this one away. */
export const isUntouched = (d: MailDraft): boolean =>
  d.files.length === 0 && d.state === 'writing' && draftText(d) === d.start

const isPeople = (v: unknown): v is MailAddress[] =>
  Array.isArray(v) && v.every((a: unknown) => typeof (a as MailAddress | null)?.email === 'string')

type Kept = Partial<MailDraft> & { id: string }

/** What is in the storage, by id. A draft that is damaged is left out. */
function readKept(): Map<string, Kept> {
  let list: unknown
  try {
    list = JSON.parse(localStorage.getItem(MAIL_DRAFTS) ?? '[]')
  } catch {
    return new Map()
  }
  if (!Array.isArray(list)) return new Map()
  return new Map(
    (list as (Partial<MailDraft> | null)[]).flatMap((d) =>
      typeof d?.id === 'string' &&
      typeof d.mailboxId === 'string' &&
      typeof d.text === 'string' &&
      typeof d.subject === 'string' &&
      [d.to, d.cc, d.bcc].every(isPeople)
        ? [[d.id, d as Kept]]
        : [],
    ),
  )
}

/** As it is kept: the files and the formatting are elsewhere (lib/mailFiles.ts). */
const toKeep = ({ files: _files, html, ...rest }: MailDraft): Kept => ({
  ...rest,
  ...(html !== undefined && { rich: true }),
})

const fromKept = (d: Kept): MailDraft => ({
  ...(d as MailDraft),
  start: d.start ?? '',
  at: d.at ?? 0,
  files: [],
})

const CLOSED = 'Not sent yet: Atrium closed before this mail went out.'
const CLOSED_SENDING =
  'Atrium closed while this was being sent. Look in your sent mail before you send it again.'

const stopped = (d: MailDraft): MailDraft =>
  d.state === 'writing'
    ? d
    : {
        ...d,
        state: 'writing',
        sendAt: undefined,
        problem: d.state === 'sending' ? CLOSED_SENDING : CLOSED,
      }

/**
 * How each draft was when this page last read or wrote it. Several pages of Atrium share the
 * storage, so each of them only writes what it changed itself.
 */
let seen = new Map<string, string>()

/**
 * Reads what was being written, without the files. A mail that was on its way out says so. With
 * another page open (`beside`) that one is still sending it, so then it is left out.
 */
export function loadMailDrafts(beside = false): MailDraft[] {
  const drafts = [...readKept().values()].filter((d) => !beside || !goesOut(d))
  seen = new Map(drafts.map((d) => [d.id, JSON.stringify(d)]))
  return drafts.map((d) => stopped(fromKept(d)))
}

const goesOut = (d: Kept): boolean => d.state === 'held' || d.state === 'sending'

let timer: ReturnType<typeof setTimeout> | undefined
let latest: readonly MailDraft[] = []

export function flushMailDrafts(): void {
  if (timer === undefined) return
  clearTimeout(timer)
  timer = undefined
  write(latest)
}

function write(drafts: readonly MailDraft[]): void {
  const own = new Map(drafts.map((d) => [d.id, toKeep(d)]))
  const next: Kept[] = []
  const kept = readKept()
  for (const [id, theirs] of kept) {
    const mine = own.get(id)
    // Not here: thrown away or sent here when this page knew it, and else of another page.
    if (!mine) {
      if (!seen.has(id)) next.push(theirs)
    } else next.push(JSON.stringify(mine) === seen.get(id) ? theirs : mine)
  }
  for (const [id, mine] of own) {
    // One that did not change here and is gone was thrown away or sent by another page.
    if (!kept.has(id) && JSON.stringify(mine) !== seen.get(id)) next.push(mine)
  }
  try {
    localStorage.setItem(MAIL_DRAFTS, JSON.stringify(next))
  } catch {
    // Storage may be full or unavailable; the text then lasts for this session only.
    return
  }
  // What another page changed stays new here until takeMailDrafts has it.
  seen = new Map(
    [...own].flatMap(([id, mine]) => {
      const now = JSON.stringify(mine)
      const before = seen.get(id)
      return next.includes(mine) ? [[id, now]] : before === undefined ? [] : [[id, before]]
    }),
  )
}

/** Writes at most a few times a second, so typing stays light. `now` is for a change of state. */
export function saveMailDrafts(drafts: readonly MailDraft[], now = false): void {
  latest = drafts
  timer ??= setTimeout(flushMailDrafts, 300)
  if (now) flushMailDrafts()
}

/**
 * The drafts of this page after another page of Atrium wrote in the storage; null when nothing is
 * new. What changed here too stays as it is here, and so does `open`, which somebody has before them.
 */
export function takeMailDrafts(
  drafts: readonly MailDraft[],
  open: string | null,
): MailDraft[] | null {
  const kept = readKept()
  let changed = false
  const next = drafts.flatMap((d) => {
    if (JSON.stringify(toKeep(d)) !== seen.get(d.id)) return [d]
    const theirs = kept.get(d.id)
    if (!theirs || goesOut(theirs)) {
      // Thrown away or sent there. Forgotten here, so this page does not throw it away as well.
      seen.delete(d.id)
      changed = true
      return []
    }
    const text = JSON.stringify(theirs)
    if (d.id === open || text === seen.get(d.id)) return [d]
    seen.set(d.id, text)
    changed = true
    return [fromKept(theirs)]
  })
  for (const [id, theirs] of kept) {
    if (goesOut(theirs) || drafts.some((d) => d.id === id)) continue
    seen.set(id, JSON.stringify(theirs))
    changed = true
    next.push(fromKept(theirs))
  }
  if (!changed) return null
  latest = next
  return next
}

/** This page goes away while others stay: they have to show what it did not send any more. */
export function leaveMailDrafts(drafts: readonly MailDraft[]): void {
  clearTimeout(timer)
  timer = undefined
  write(drafts.map(stopped))
}
