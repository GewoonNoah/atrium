/**
 * What Atrium leaves behind when it restarts for an update by itself, so that it comes back the way
 * it was: in the tray when it was there, and with the same conversations in windows of their own.
 */

export const COME_BACK_FILE = 'update-away.json'
/** After this it is a normal start. */
export const COME_BACK_MS = 15 * 60 * 1000
const MAX_CHATS = 20

export interface ComeBack {
  /** The version that was installed. It is tried once: it must not restart Atrium all night. */
  version: string
  at: number
  hidden: boolean
  chats: string[]
}

export function readComeBack(text: string): ComeBack | null {
  try {
    const { version, at, hidden, chats } = JSON.parse(text) as Partial<ComeBack>
    if (typeof version !== 'string' || typeof at !== 'number') return null
    const keys = Array.isArray(chats) ? chats : []
    return {
      version,
      at,
      hidden: hidden === true,
      chats: keys.filter((key) => typeof key === 'string' && !!key).slice(0, MAX_CHATS),
    }
  } catch {
    return null
  }
}

/** Whether this start is the one after such an update, also when the update did not go in. */
export const isBack = (note: ComeBack | null, now: number): note is ComeBack =>
  !!note && now >= note.at && now - note.at < COME_BACK_MS
