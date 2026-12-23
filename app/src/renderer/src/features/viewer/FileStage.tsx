import { File as FileIcon } from 'lucide-react'
import { LoadFailed } from '@/components/LoadFailed'
import { later } from '@/lib/later'
import { useEffect, useState } from 'react'
import type { Attachment } from '@/api/types'
import { bridgeError } from '@/lib/ai'
import { displayName, readerName } from '@/lib/files'
import { formatFileSize } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { srcOf } from '../thread-parts/save'
import { StageError } from './StageError'

const WebDocumentFrame = later(
  () => import('./WebDocumentFrame').then((m) => m.WebDocumentFrame),
  LoadFailed,
)

/** The most text that is shown without the desktop app. */
const TEXT_MAX = 1024 * 1024
const TEXT = /\.(csv|tsv|txt|md|log|json|xml|ya?ml|ini|sql|js|ts|tsx|css|py|go|sh|ps1|srt|vtt)$/i

type Shown = { frame: string; pdf: boolean } | { text: string }

/** A PDF, Word, Excel, csv or text file, in the viewer itself. */
export function DocumentStage({
  attachment: a,
  onSave,
}: {
  attachment: Attachment
  onSave: () => void
}) {
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const name = readerName(displayName(a.name) || 'file', a.name, a.mime) ?? a.name
  const url = srcOf(a)

  useEffect(() => {
    if (isWebVersion) return
    let live = true
    const load = async (): Promise<Shown | null> => {
      if (window.atrium?.showFile)
        return { frame: await window.atrium.showFile({ url, name }), pdf: /\.pdf$/i.test(name) }
      if (!TEXT.test(name)) return null
      const response = await fetch(url)
      if (!response.ok) throw new Error()
      return { text: (await response.text()).slice(0, TEXT_MAX) }
    }
    load().then(
      (result) => {
        if (!live) return
        if (result) setShown(result)
        else setError('Save this file to open it.')
      },
      (e: unknown) => live && setError(bridgeError(e, 'Could not open this file')),
    )
    return () => {
      live = false
    }
  }, [url, name, attempt])

  if (isWebVersion)
    return (
      <WebDocumentFrame
        key={url}
        load={async () => {
          const response = await fetch(url)
          if (!response.ok) throw new Error('Atrium could not read this file.')
          return response.blob()
        }}
        name={name}
        onSave={onSave}
      />
    )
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
      ) : 'text' in shown ? (
        <pre className="viewer-doc viewer-text" tabIndex={0}>
          {shown.text}
        </pre>
      ) : (
        <iframe
          className="viewer-doc"
          // Without the list of pages, which takes a third of the width.
          src={shown.pdf ? `${shown.frame}#navpanes=0` : shown.frame}
          title={name}
          // The PDF reader does not start in a sandbox; a page made of a document runs nothing.
          sandbox={shown.pdf ? undefined : 'allow-popups'}
        />
      )}
    </div>
  )
}

/** A file that Atrium cannot show: what it is, and a way to get it. */
export function OtherStage({
  attachment: a,
  onSave,
}: {
  attachment: Attachment
  onSave: () => void
}) {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(a.name)?.[1]?.toUpperCase()
  return (
    <div className="lightbox-stage">
      <div className="viewer-card">
        <span className="viewer-card-icon" aria-hidden="true">
          <FileIcon size={32} />
          {ext && <i>{ext}</i>}
        </span>
        <b>
          <bdi>{displayName(a.name) || 'File'}</bdi>
        </b>
        {a.size !== undefined && <span>{formatFileSize(a.size)}</span>}
        <p>Atrium cannot show this kind of file.</p>
        <div className="viewer-card-actions">
          <button type="button" className="btn" onClick={onSave}>
            Save
          </button>
        </div>
      </div>
    </div>
  )
}
