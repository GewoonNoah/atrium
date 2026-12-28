import { useCallback, useState } from 'react'
import type { Mailbox, MicrosoftAsk } from '@/api/mail'
import { getClient } from '@/api/session'
import { errorMessage } from '../dialogs/kit'
import { useBrowserSignIn } from '../useBrowserSignIn'

const calls = {
  start: (ask: MicrosoftAsk) => getClient().mail.startMicrosoft(ask),
  look: (id: string) => getClient().mail.microsoftState(id),
  cancel: (id: string) => getClient().mail.cancelMicrosoft(id),
}

/** Lets a person sign in at Microsoft. Gives null when they stopped waiting. */
export function useMicrosoftSignIn() {
  const { waiting, signIn: ask, stop } = useBrowserSignIn(calls)
  const signIn = useCallback(
    async (who: MicrosoftAsk): Promise<Mailbox | null> => (await ask(who))?.mailbox ?? null,
    [ask],
  )
  return { waiting, signIn, stop }
}

/** Signs in again for a mailbox that is there. */
export function MicrosoftAgain({ id, onDone }: { id: string; onDone?: () => void }) {
  const { waiting, signIn, stop } = useMicrosoftSignIn()
  const [error, setError] = useState<string | null>(null)
  const start = (): void => {
    setError(null)
    signIn({ mailbox_id: id })
      .then((box) => box && onDone?.())
      .catch((e: unknown) => setError(errorMessage(e)))
  }
  return (
    <>
      <button type="button" className="btn" onClick={waiting ? stop : start}>
        {waiting ? 'Stop waiting' : 'Sign in with your browser'}
      </button>
      {waiting && <span className="dlg-meta">Finish signing in on the page in your browser.</span>}
      {error && (
        <span className="dlg-meta" role="alert">
          {error}
        </span>
      )}
    </>
  )
}
