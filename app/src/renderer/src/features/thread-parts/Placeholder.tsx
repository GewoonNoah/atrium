import { useState } from 'react'

/** A spinner that only shows when something takes a moment, see .late in thread.css. */
export function LateSpinner() {
  return (
    <span className="late">
      <span className="spinner" aria-hidden="true" />
    </span>
  )
}

/** Pictures that were shown before: rows leave the page while you scroll, and come back. */
const shown = new Set<string>()

/** A picture fades in the first time it loads, not again when its row mounts again. */
export function useAppear(key: string) {
  const [first] = useState(() => !shown.has(key))
  const [loaded, setLoaded] = useState(false)
  return {
    className: !first ? undefined : loaded ? 'appear' : 'arriving',
    waiting: first && !loaded,
    onLoad: (): void => {
      shown.add(key)
      setLoaded(true)
    },
  }
}
