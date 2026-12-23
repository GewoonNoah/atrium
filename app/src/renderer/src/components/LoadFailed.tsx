import { useEffect } from 'react'
import { checkWebUpdate, reloadPage, useWebUpdate } from '@/lib/webUpdate'

/** In the place of a screen whose code did not come: mostly because the server has a newer version. */
export function LoadFailed() {
  const status = useWebUpdate((s) => s.status)
  useEffect(() => void checkWebUpdate(), [])
  if (status === 'idle' || status === 'checking')
    return (
      <main className="stage">
        <span className="spinner" role="status" aria-label="Loading" />
      </main>
    )
  const newer = status === 'ready'
  return (
    <main className="stage load-failed" role="alert">
      <h1>{newer ? 'There is a new version of Atrium' : 'This page could not be loaded'}</h1>
      <p>
        {newer
          ? 'Update to open this page. What you were writing stays.'
          : 'Check your connection and try again. What you were writing stays.'}
      </p>
      <button type="button" className="btn primary" onClick={() => void reloadPage()}>
        {newer ? 'Update now' : 'Try again'}
      </button>
    </main>
  )
}
