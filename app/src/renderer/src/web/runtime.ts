import { logOut } from './account'
import { flushMailDrafts } from '@/lib/mailDrafts'
import { startAgain } from '@/lib/page'
import { flushDrafts } from '@/lib/prefs'
import { closeChatWindows } from './ownWindow'
import { pushOff } from './push'
import { forgetShared } from './shared'
import { forgetEverything, loadSession } from './session'

function forget(notice?: string): void {
  // What still waits to be written would come back in the storage while the page reloads.
  flushDrafts()
  flushMailDrafts()
  void forgetEverything(notice)
}

/** Signs this browser out and starts from an empty page. */
export async function signOutOfBrowser(): Promise<void> {
  const session = loadSession()
  closeChatWindows()
  await pushOff()
  await forgetShared()
  const ended = !session || (await logOut(session.token))
  forget(
    ended
      ? undefined
      : 'The server could not be reached, so this browser can still be in your list of devices. Remove it there on your computer.',
  )
  startAgain()
}

/** The account ended this session: signed out on a computer, or the key was replaced. */
export function sessionEnded(): void {
  void pushOff()
  void forgetShared()
  forget('This browser was signed out. Sign in again to go on.')
  startAgain()
}
