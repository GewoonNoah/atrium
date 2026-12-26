import type { Mailbox } from '@/api/mail'
import { inAtrium } from '@/lib/mail'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'

/**
 * Starts the sign-in of a mailbox. Only a web mailbox signs in on its own page: the others are in
 * Atrium itself, so opening one shows the same list again.
 */
export function signInAtBox(box: Mailbox): void {
  const { openDialog, openMailboxPage, showToast } = useStore.getState()
  if (isWebVersion && inAtrium(box)) {
    showToast('Sign in to this mailbox in Atrium on your computer')
    return
  }
  if (box.kind === 'web') openMailboxPage(box.id)
  else if (box.provider === 'microsoft') openDialog({ type: 'mail-signin', id: box.id })
  else openDialog({ type: 'mail-edit', id: box.id })
}
