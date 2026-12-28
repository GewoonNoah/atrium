import { allMovedTo, findPlace } from '@/lib/moved'
import { startAgain } from '@/lib/page'
import { useStore } from '@/store'
import { computers } from './account'
import { chooseComputer, chosenComputer, loadSession, stayHere, staysHere } from './session'

/** Goes on with the chats of the Atrium with this name. False when it cannot be reached. */
export async function goTo(name: string): Promise<boolean> {
  const session = loadSession()
  if (!session) return false
  const here = chosenComputer()
  const place = findPlace(
    (await computers(session)).filter((c) => c.id !== here),
    name,
  )
  if (!place || chosenComputer() !== here) return false
  useStore.getState().flushHeld() // a message that waits for Undo belongs to the chats of now
  chooseComputer(place.id)
  startAgain()
  return true
}

/**
 * This browser remembers the computer of last time. When all accounts of that one moved, such as to
 * the cloud, it follows them. Only when the page opens, so nobody is interrupted, and not when the
 * person chose this computer after the move: then they want to see the old chats.
 */
export function followMoved(picked: string | null): () => void {
  const look = (): boolean => {
    const { loaded, copied, accounts } = useStore.getState()
    if (!loaded || copied) return false // the copy of last time does not say how it is now
    const place = allMovedTo(Object.values(accounts))
    if (!place) return true
    if (picked !== null && picked === chosenComputer()) stayHere()
    else if (!staysHere()) void goTo(place).catch(() => undefined) // the inbox has a button too
    return true
  }
  if (look()) return () => undefined
  const stop = useStore.subscribe(() => {
    if (look()) stop()
  })
  return stop
}
