import { useCallback, useEffect, useState } from 'react'
import { useStore } from '@/store'
import { Buttons, Loading, Modal, closeDialog, errorMessage } from '../dialogs/kit'
import { useMicrosoftSignIn } from './microsoft'

/** Opens the page of Microsoft right away for a mailbox that has to sign in, and waits for it. */
export function SignInMailbox({ id }: { id: string }) {
  const box = useStore((s) => s.mail.boxes.find((b) => b.id === id))
  const { signIn } = useMicrosoftSignIn()
  const [error, setError] = useState<string | null>(null)

  const start = useCallback((): void => {
    setError(null)
    signIn({ mailbox_id: id })
      .then((done) => {
        if (!done) return
        closeDialog()
        useStore.getState().showToast('Signed in', { tone: 'done' })
      })
      .catch((e: unknown) => setError(errorMessage(e)))
  }, [id, signIn])

  useEffect(() => {
    // Not in the effect itself: React runs that twice while developing, which opens two pages.
    const timer = setTimeout(start)
    return () => clearTimeout(timer)
  }, [start])

  if (!box) return null
  return (
    <Modal
      label="Sign in at Microsoft"
      title="Sign in at Microsoft"
      sub={box.email}
      width={420}
      onClose={closeDialog}
      onSubmit={start}
      busy={!error}
      error={error}
      foot={<Buttons onClose={closeDialog} label="Try again" busyLabel="Waiting…" busy={!error} />}
    >
      {!error && (
        <Loading text="Finish signing in on the page in your browser. Atrium goes on by itself." />
      )}
    </Modal>
  )
}
