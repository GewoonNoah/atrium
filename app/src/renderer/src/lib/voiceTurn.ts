import type { VoiceAnswer } from '@/api/types'
import { afterName } from './speech'

/**
 * When someone is done talking, and whether they talk through the voice of Atrium. Both are decided
 * on the words, so "yes" goes at once and "send Sanne that" gets the time to think.
 */

type Ask = VoiceAnswer['ask']

const fold = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

const YES =
  /^(?:ja|jawel|jep|ja (?:hoor|graag|doe maar|prima|goed|is goed|verstuur|stuur maar)|doe maar|is goed|prima|oke|ok|okay|akkoord|klopt|verstuur|verstuur maar|yes|yep|yeah|sure|yes please|go ahead|send it|do it)$/
const NO = /^(?:nee|no|nope|nee hoor)$/
const QUICK =
  /^(?:stop|klaar|genoeg|volgende|verder|overslaan|sla over|herhaal|herhaal dat|nog een keer|nog eens|terug|vooruit|sluit|sluiten|annuleer|laat maar|niet doen|help|omhoog|omlaag|naar boven|naar beneden|scroll|sneller|langzamer|archiveer|archiveer dit|lees voor|alles|maak ongedaan|done|enough|next|skip|repeat|repeat that|again|back|forward|close|cancel|never mind|up|down|faster|slower|undo|archive this|read it|that s all|dat was het)$/
/** Nobody stops here: something still has to come. */
const OPEN_END =
  /(?:^|\s)(?:dat|naar|aan|van|voor|met|en|of|maar|want|om|omdat|de|het|een|mijn|zijn|haar|hun|ik|je|we|is|als|over|op|in|te|zeg|vraag|stuur|app|mail|uh|uhm|eh|ehm|that|to|for|with|and|or|but|because|the|a|an|my|his|her|their|i|you|if|about|on|at|say|ask|tell|send|um|er)$/
const STARTS =
  /^(?:stuur|zeg|vertel|vraag|app|mail|antwoord|reageer|lees|open|toon|laat|ga|zoek|zet|maak|archiveer|markeer|demp|herinner|plan|verwijder|verander|blokkeer|bewaar|start|wat|wie|wanneer|hoeveel|hoe|heb|is|geef|sla|scroll|sluit|volgende|send|tell|ask|text|message|reply|answer|react|read|show|go|find|search|set|make|archive|mark|mute|remind|schedule|delete|change|block|save|what|who|when|how|did|have|give|skip|close|next)$/

/** After this much silence a sentence is over, when its words are not known yet. */
export const PAUSE_MS = 1200

/** How much silence is enough after these words, in milliseconds. */
export function patience(text: string, ask: Ask): number {
  const said = fold(text)
  if (!said) return PAUSE_MS
  if (ask === 'text') return OPEN_END.test(said) ? 2200 : 1400
  if (YES.test(said) || QUICK.test(said)) return 350
  // "No" often goes on with what it should be.
  if (NO.test(said)) return 750
  return OPEN_END.test(said) ? 1900 : 900
}

/** The same while it waits for the name of Atrium. Other talk needs no patience at all. */
export function namePatience(text: string): number {
  const wish = afterName(text)
  if (wish === null) return 350
  return wish ? patience(wish, '') : 800
}

/**
 * What someone said through the voice of Atrium, or null when it was that voice itself, out of the
 * speakers, or a talk in the room. Empty is only the name: be quiet and listen.
 */
export function interruption(text: string, spoken: string, ask: Ask): string | null {
  const out = new Set(fold(spoken).split(' '))
  const called = afterName(text)
  if (called !== null && afterName(spoken) === null && !out.has('atrium')) {
    // A yes counts only after the whole question was heard.
    return ask === 'yes' && YES.test(fold(called)) ? '' : called
  }
  const words = fold(text).split(' ').filter(Boolean)
  if (words.length === 0 || (ask === 'yes' && YES.test(words.join(' ')))) return null
  const echo = words.filter((w) => out.has(w)).length
  const short = words.join(' ')
  if (QUICK.test(short) || NO.test(short) || YES.test(short)) return echo === 0 ? text : null
  return words.length >= 2 && STARTS.test(words[0]!) && echo * 3 <= words.length ? text : null
}
