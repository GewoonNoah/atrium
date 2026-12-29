import { ChevronDown } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { Attachment } from '@/api/types'
import { useStore } from '@/store'
import { srcOf } from '../thread-parts/save'

type Read<T> = { size: number; file: T } | 'loading' | 'failed'

interface Props<T> {
  attachment: Attachment
  /** Reads what the file says about itself. The same function every time. */
  read: (url: string, signal: AbortSignal) => Promise<{ size: number; file: T }>
  usual: (file: T | null, size?: number) => ReactNode
  more: (file: T | null, size?: number) => ReactNode
}

/** The technical details beside what is open: the usual ones, and the rest for who wants them. */
export function DetailsPanel<T>({ attachment, read, usual, more }: Props<T>) {
  const here = !attachment.state
  const url = here ? srcOf(attachment) : null
  const [result, setResult] = useState<Read<T>>('loading')
  const all = useStore((s) => s.prefs.viewerDetailsMore)

  useEffect(() => {
    if (!url) return
    const stop = new AbortController()
    read(url, stop.signal)
      .then(setResult)
      .catch(() => {
        if (!stop.signal.aborted) setResult('failed')
      })
    return () => stop.abort()
  }, [url, read])

  const done = typeof result === 'object' ? result : null
  const size = done?.size ?? attachment.size
  return (
    <aside className="viewer-details" aria-label="Details">
      {usual(done?.file ?? null, size)}
      <button
        type="button"
        className="viewer-more"
        aria-expanded={all}
        onClick={() => useStore.getState().setPref('viewerDetailsMore', !all)}
      >
        More details <ChevronDown size={16} aria-hidden="true" />
      </button>
      {all && more(done?.file ?? null, size)}
      {here && result === 'failed' && <p>The rest could not be read from the file.</p>}
      {!here && <p>The rest shows when the file is here.</p>}
    </aside>
  )
}
