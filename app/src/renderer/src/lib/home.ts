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

interface Home {
  mail: MailState
  /** The computer whose window can do things for this page. */
  window: string | null
}

export const useHome = create<Home>(() => ({
  mail: isWebVersion ? 'looking' : 'here',
  window: null,
}))

export const mailHere = (): boolean => useHome.getState().mail === 'here'
