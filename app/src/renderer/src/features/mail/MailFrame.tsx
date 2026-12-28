import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { HtmlFrame } from '@/components/HtmlFrame'
import { isWebVersion } from '@/lib/web'

interface Shown {
  id: string
  title: string
  /** Pictures from the internet too. */
  images: boolean
}

/** A mail with formatting as its sender made it, in a frame that runs nothing of it. */
export function MailFrame({ id, title, images }: Shown) {
  if (isWebVersion) return <WebMailBody id={id} title={title} images={images} />
  return (
    <iframe
      className="mail-frame"
      title={title}
      src={getClient().mail.frameUrl(id, images)}
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
    />
  )
}

/** The mail itself in the browser version, where the frame cannot get it from the computer. */
function WebMailBody({ id, title, images }: Shown) {
  const [html, setHtml] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    import('@/lib/mailFrame')
      .then(({ mailHtml }) => mailHtml(getClient(), id))
      .then(
        (text) => live && setHtml(text),
        (e: unknown) => live && setProblem(e instanceof Error ? e.message : ''),
      )
    return () => {
      live = false
    }
  }, [id, attempt])
  if (html !== null)
    return <HtmlFrame className="mail-frame" html={html} title={title} images={images} />
  return (
    <div className="empty">
      {problem !== null ? (
        <>
          <h2>This mail could not be opened</h2>
          <p>{problem}</p>
          <button
            className="btn"
            onClick={() => {
              setProblem(null)
              setAttempt((n) => n + 1)
            }}
          >
            Try again
          </button>
        </>
      ) : (
        <span className="spinner" role="status" aria-label="Opening" />
      )}
    </div>
  )
}
