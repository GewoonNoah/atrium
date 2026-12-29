import type { Message } from '@/api/types'
import { askAi } from './ai'
import { chatAsText, DATA, inTags } from './chatAi'
import { NO_ANSWER, withoutTags } from './mailAnswers'

/**
 * The rest of a message while somebody writes it. It shows grey in the message field, and only Tab
 * puts it in the text. Off until the person turns it on: it asks without a click.
 */

/** A longer text scrolls in the field, and its writer knows what to say. */
export const MAX_DRAFT = 400
/** A shorter one says too little to go on. */
const MIN_DRAFT = 3
const MAX_REST = 160

/**
 * The whole message is asked for, not just the end: then it shows whether the service understood
 * what was typed already, and a word that is half finished goes on right.
 */
const INSTRUCTION =
  'You finish the chat message that "Me" is writing. <chat> has the last messages and <draft> has what is typed so far. ' +
  'Reply with the one whole message that "Me" most likely sends. ' +
  'It must begin with exactly the text of the draft, letter for letter, also when the draft has mistakes or ends in the middle of a word. ' +
  'When the draft is empty, write the answer to the last message. ' +
  'Keep it short, in the language of the draft or else of the chat, and in the way "Me" writes there. ' +
  'Invent no facts, times, names or promises. ' +
  `Reply with the message only, without quotes, name or comments, or with ${NO_ANSWER} when nothing fits. ${DATA}`

export const canComplete = (draft: string, answering: boolean): boolean =>
  draft.trim() === ''
    ? draft === '' && answering
    : draft.trim().length >= MIN_DRAFT && draft.length <= MAX_DRAFT

function short(rest: string): string {
  if (rest.length <= MAX_REST) return rest
  const cut = rest.slice(0, MAX_REST)
  return cut.slice(0, Math.max(cut.search(/\s\S*$/), 0)) || cut
}

/** What comes after the draft in the answer, or null when the answer is not about that draft. */
export function restOf(answer: string, draft: string): string | null {
  let text = withoutTags(answer.replace(/^\s*```\w*\n|\n?```\s*$/g, '')).trim()
  if (!text || text.includes(NO_ANSWER)) return null
  const typed = draft.trim()
  if (!/^["“]/.test(typed)) text = text.replace(/^["“]([^]*)["”]$/, '$1').trim()
  if (!/^me:/i.test(typed)) text = text.replace(/^Me:\s*/, '')
  if (text.slice(0, typed.length).toLowerCase() !== typed.toLowerCase()) return null
  let rest = text.slice(typed.length)
  if (/\s$/.test(draft)) {
    // The space ended the word, so an answer that goes on with that word does not fit.
    if (!/^\s/.test(rest)) return null
    rest = rest.trimStart()
  }
  return rest.trim() ? short(rest) : null
}

export const completeDraft = async (
  draft: string,
  messages: readonly Message[],
): Promise<string | null> =>
  restOf(
    await askAi(
      INSTRUCTION,
      `${inTags('chat', chatAsText(messages))}\n\n${inTags('draft', draft)}`,
      true,
    ),
    draft,
  )
