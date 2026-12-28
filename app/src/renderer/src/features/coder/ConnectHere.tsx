import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { Problem } from '../settings-parts/connect/Steps'

/**
 * Connects the T3 Code of this computer without a code to copy. Only in the app: a browser may be
 * on any computer, and cannot ask T3 Code for a code.
 */
export function ConnectHere({ read, busy }: { read: boolean; busy: boolean }) {
  const away = useStore((s) => !!s.health?.always_on)
  const [doors, setDoors] = useState<{ here: boolean; away: boolean } | null>(null)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    getClient()
      .t3Here()
      .then(
        (found) => live && setDoors(found),
        () => undefined,
      )
    return () => {
      live = false
    }
  }, [])
  if (!doors?.here) return null

  const connect = async (): Promise<void> => {
    setAsking(true)
    setError(null)
    try {
      const fields = await getClient().pairT3(read, away)
      await useStore.getState().submitLogin({ fields })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setAsking(false)
    }
  }
  if (away && !doors.away)
    return (
      <p className="fine">
        T3 Code is on this computer. Turn on T3 Connect in its settings, so that the Cloud can reach
        it. Then open this page again.
      </p>
    )
  return (
    <>
      <button
        type="button"
        className="btn primary"
        disabled={asking || busy}
        onClick={() => void connect()}
      >
        Connect T3 Code on this computer
      </button>
      {error && <Problem text={error} />}
      <p className="fine">Or connect another computer:</p>
    </>
  )
}
