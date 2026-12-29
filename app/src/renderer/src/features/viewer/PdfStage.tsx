import { useEffect, useRef, useState } from 'react'
import { isWebVersion } from '@/lib/web'
import { asPdf, framesPdf } from './pdf'
import { PdfPages } from './PdfPages'
import { StageError } from './StageError'

/** A PDF, which Atrium draws itself: the same in the app and in every browser. */
export function PdfStage({
  load,
  name,
  onSave,
  onWindow,
}: {
  load: () => Promise<Blob>
  name: string
  onSave: () => void
  /** Opens the reader of Chromium, which can print and search. */
  onWindow?: () => void
}) {
  const [blob, setBlob] = useState<Blob | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  /** The address for the reader of the browser, once somebody asks for that one. */
  const [frame, setFrame] = useState('')
  const get = useRef(load)

  useEffect(() => {
    let live = true
    get
      .current()
      .then(asPdf)
      .then(
        (pdf) => live && setBlob(pdf),
        (e: unknown) =>
          live && setError((e instanceof Error && e.message) || 'Could not open this file'),
      )
    return () => {
      live = false
    }
  }, [attempt])
  useEffect(() => () => URL.revokeObjectURL(frame), [frame])

  if (error)
    return (
      <StageError
        text={error}
        onRetry={() => {
          setError('')
          setBlob(null)
          setAttempt((n) => n + 1)
        }}
        onSave={onSave}
      />
    )
  if (frame)
    return (
      <div className="lightbox-stage document">
        <iframe className="viewer-doc" src={`${frame}#navpanes=0`} title={name} />
      </div>
    )
  const inFrame =
    blob && isWebVersion && framesPdf() ? () => setFrame(URL.createObjectURL(blob)) : undefined
  return (
    <div className="lightbox-stage pdf">
      {blob ? (
        <PdfPages blob={blob} name={name} onError={setError} onReader={onWindow ?? inFrame} />
      ) : (
        <span className="spinner" role="status" aria-label="Loading" />
      )}
    </div>
  )
}
