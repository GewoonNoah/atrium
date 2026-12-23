import { logOut } from './account'
import { pushOff } from './push'
import { forgetEverything, loadSession } from './session'

/** Signs this browser out and starts from an empty page. */
export async function signOutOfBrowser(): Promise<void> {
  const session = loadSession()
  await pushOff()
  if (session) await logOut(session.token)
  forgetEverything()
  location.reload()
}

/** The account ended this session: signed out on a computer, or the key was replaced. */
export function sessionEnded(): void {
  void pushOff()
  forgetEverything('This browser was signed out. Sign in again to go on.')
  location.reload()
}
