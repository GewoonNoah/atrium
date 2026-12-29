import { File as FileIcon } from 'lucide-react'
import { LoadFailed } from '@/components/LoadFailed'
import { later } from '@/lib/later'
import { useEffect, useRef, useState } from 'react'
import type { Attachment } from '@/api/types'
import { bridgeError } from '@/lib/ai'
import { displayName } from '@/lib/files'
import { formatFileSize } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { isPdf } from './pdf'
import { StageError } from './StageError'

const PdfStage = later(() => import('./PdfStage').then((m) => m.PdfStage), LoadFailed)
const WebDocumentFrame = later(
  () => import('./WebDocumentFrame').then((m) => m.WebDocumentFrame),
  LoadFailed,
)

/** The most text that is shown without the desktop app. */
const TEXT_MAX = 1024 * 1024
const TEXT = /\.(csv|tsv|txt|md|log|json|xml|ya?ml|ini|sql|js|ts|tsx|css|py|go|sh|ps1|srt|vtt)$/i

type Shown = { frame: string } | { text: string }

interface DocumentProps {
  url: string
  /** Its name for the reader, see `readerName`. */
  name: string
  load: () => Promise<Blob>
  onSave: () => void
  /** Opens it in a window of its own, in the app. */
  onWindow?: () => void
}

/** A PDF, Word, Excel, csv or text file of a chat or a mail, in the viewer itself. */
export function DocumentStage({ onWindow, ...file }: DocumentProps) {
  if (isPdf(file.name)) return <PdfStage key={file.url} {...file} onWindow={onWindow} />
  if (isWebVersion) return <WebDocumentFrame key={file.url} {...file} />
  return <OfficeStage {...file} />
}

/** Word, Excel, csv and text in the app, which makes a page of it. */
function OfficeStage({ url, name, load: get, onSave }: Omit<DocumentProps, 'onWindow'>) {
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const blob = useRef(get)

  useEffect(() => {
    let live = true
    const load = async (): Promise<Shown | null> => {
      if (window.atrium?.showFile) return { frame: await window.atrium.showFile({ url, name }) }
      if (!TEXT.test(name)) return null
      return { text: (await (await blob.current()).text()).slice(0, TEXT_MAX) }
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
        <iframe className="viewer-doc" src={shown.frame} title={name} sandbox="allow-popups" />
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
