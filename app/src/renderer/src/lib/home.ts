import { create } from 'zustand'
import { isWebVersion } from './web'

/**
 * Where mail and the window of the desktop app are. In that app: here. A browser reaches them on a
 * computer of the person (src/web/home.ts), which can be another one than the chats come from.
 */
export type MailState =
  /** It can be used. */
  | 'here'
  /** The computer is there, but the person did not allow mail in the browser. */
  | 'off'
  /** That computer has an Atrium from before this was possible. */
  | 'old'
  /** No computer can be reached. */
  | 'away'
  | 'looking'

/** How it goes with asking the computer for mail in the browser. */
export type MailAsk = 'none' | 'waiting' | 'denied'

interface Home {
  mail: MailState
  /** Null when that computer cannot be asked: its Atrium is from before this was possible. */
  ask: MailAsk | null
  /** The computer whose window can do things for this page. */
  window: string | null
  /** The calendars come from the Cloud and not from a computer. */
  cloudCalendars: boolean
}

export const useHome = create<Home>(() => ({
  mail: isWebVersion ? 'looking' : 'here',
  ask: null,
  window: null,
  cloudCalendars: false,
}))

export const mailHere = (): boolean => useHome.getState().mail === 'here'
