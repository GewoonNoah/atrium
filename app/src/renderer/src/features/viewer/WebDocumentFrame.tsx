import { useEffect, useRef, useState } from 'react'
import { HtmlFrame } from '@/components/HtmlFrame'
import { readDocument } from '@/lib/webDocument'
import { StageError } from './StageError'

type Shown = { pdf: string } | { html: string }

/** A PDF, Word, Excel, csv or text file in the browser version. */
export function WebDocumentFrame({
  load,
  name,
  onSave,
}: {
  load: () => Promise<Blob>
  name: string
  onSave: () => void
}) {
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const get = useRef(load)

  useEffect(() => {
    let live = true
    let url = ''
    get
      .current()
      .then((blob) => readDocument(blob, name))
      .then(
        (doc) => {
          if (!live) return
          if ('html' in doc) return setShown(doc)
          url = URL.createObjectURL(doc.pdf)
          setShown({ pdf: url })
        },
        (e: unknown) =>
          live && setError((e instanceof Error && e.message) || 'Could not open this file'),
      )
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [name, attempt])

  if (error)
    return (
      <StageError
        text={error}
        onRetry={() => {
          setError('')
          setAttempt((n) => n + 1)
        }}
        onSave={onSave}
      />
    )
  return (
    <div className="lightbox-stage document">
      {!shown ? (
        <span className="spinner" role="status" aria-label="Loading" />
      ) : 'html' in shown ? (
        <HtmlFrame className="viewer-doc" html={shown.html} title={name} />
      ) : (
        <iframe className="viewer-doc" src={`${shown.pdf}#navpanes=0`} title={name} />
      )}
    </div>
  )
}
