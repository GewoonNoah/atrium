import { getClient } from '@/api/session'

/**
 * The names of the people and groups that hands-free can hear. Speech recognition writes a word it
 * knows instead of a name it never saw, so it gets them from here (core/internal/handsfree/names.go).
 */

const GOOD_FOR_MS = 60_000
/** A service reads a few hundred words at most, so it gets those of the latest chats. */
const FOR_SERVICE = 50

let known: { names: string[]; share: boolean } = { names: [], share: false }
let readAt = -Infinity

/** Reads them when they are old. Nobody waits for it: without them it still hears. */
export async function readNames(): Promise<void> {
  if (performance.now() - readAt < GOOD_FOR_MS) return
  readAt = performance.now()
  try {
    known = await getClient().voiceNames()
  } catch {
    readAt = -Infinity // an older core, or it is not there yet
  }
}

/** After the setting changed, or with the chats of another Atrium. */
export function forgetNames(): void {
  known = { names: [], share: false }
  readAt = -Infinity
}

export const namesHere = (): string[] => known.names

/** Only when the person lets their names go to the AI service. */
export const namesForService = (): string[] =>
  known.share ? known.names.slice(0, FOR_SERVICE) : []

/** A service that hears nothing can give back the names it got. */
export function isNameList(text: string, names: string[]): boolean {
  const parts = text.split(/[,.]\s*/).filter(Boolean)
  return parts.length > 2 && parts.every((p) => names.includes(p.trim()))
}
