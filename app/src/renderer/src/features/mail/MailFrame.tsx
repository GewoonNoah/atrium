import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { HtmlFrame } from '@/components/HtmlFrame'
import { useFrameHeight } from '@/hooks/useFrameHeight'
import { useDarkPage } from '@/hooks/useDarkPage'
import { isWebVersion } from '@/lib/web'

interface Shown {
  id: string
  title: string
  /** Pictures from the internet too. */
  images: boolean
  /** How high the mail is. Without it the frame has the height of its place and scrolls by itself. */
  height?: number
  onHeight?: (height: number) => void
}

interface Colored extends Shown {
  /** The color of the page in the dark theme, or nothing. */
  dark: string
}

/**
 * A mail with formatting as its sender made it, in a frame that runs nothing of it. In the dark theme
 * the core makes its colors dark too, unless somebody wants to see the original ones.
 */
export function MailFrame({ original, ...shown }: Shown & { original?: boolean }) {
  const page = useDarkPage()
  const dark = original ? '' : page
  // A new frame for every address: changing it would add to the history of the window.
  return isWebVersion ? (
    <WebMailBody key={dark} {...shown} dark={dark} />
  ) : (
    <AppMailBody key={dark} {...shown} dark={dark} />
  )
}

const look = (dark: string): string => `mail-frame${dark ? ' dark' : ''}`

function AppMailBody({ id, title, images, dark, height, onHeight }: Colored) {
  const frame = useFrameHeight(onHeight)
  return (
    <iframe
      ref={frame}
      style={{ height }}
      className={look(dark)}
      title={title}
      src={getClient().mail.frameUrl(id, images, dark)}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
    />
  )
}

/** The mail itself in the browser version, where the frame cannot get it from the computer. */
function WebMailBody({ id, title, images, dark, height, onHeight }: Colored) {
  const [html, setHtml] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    import('@/lib/mailFrame')
      .then(({ mailHtml }) => mailHtml(getClient(), id, dark))
      .then(
        (text) => live && setHtml(text),
        (e: unknown) => live && setProblem(e instanceof Error ? e.message : ''),
      )
    return () => {
      live = false
    }
  }, [id, dark, attempt])
  if (html !== null)
    return (
      <HtmlFrame
        className={look(dark)}
        html={html}
        title={title}
        images={images}
        dark={!!dark}
        height={height}
        onHeight={onHeight}
      />
    )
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
