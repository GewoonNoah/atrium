import { useRef } from 'react'

/**
 * HTML of somebody else in the browser version: a mail or a document. The sync server gives an empty
 * page that runs nothing of what is put in it and cannot reach Atrium (syncserver/webframe.go).
 */
export function HtmlFrame({
  html,
  title,
  className,
  images = false,
  dark = false,
}: {
  html: string
  title: string
  className: string
  /** Pictures from the internet too. */
  images?: boolean
  /** The HTML has a dark page. */
  dark?: boolean
}) {
  const query = [images && 'images=1', dark && 'dark=1'].filter(Boolean).join('&')
  const given = useRef(false)
  return (
    <iframe
      className={className}
      title={title}
      src={`/frame${query && `?${query}`}`}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      onLoad={(e) => {
        // Once: whatever the frame may show after this does not get the mail.
        if (given.current) return
        given.current = true
        e.currentTarget.contentWindow?.postMessage({ html }, '*')
      }}
    />
  )
}
