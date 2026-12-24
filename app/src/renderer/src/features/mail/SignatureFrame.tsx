import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { HtmlFrame } from '@/components/HtmlFrame'
import { isWebVersion } from '@/lib/web'

/** A signature with formatting, the way it goes out. */
export function SignatureFrame({ mailboxId }: { mailboxId: string }) {
  if (isWebVersion) return <WebFrame mailboxId={mailboxId} />
  return (
    <iframe
      className="mail-sign-frame"
      title="Signature"
      src={getClient().mail.signatureUrl(mailboxId)}
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
    />
  )
}

/** In the browser version the frame cannot get it from the computer. */
function WebFrame({ mailboxId }: { mailboxId: string }) {
  const [html, setHtml] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    getClient()
      .mail.signatureFrame(mailboxId)
      .then(
        (text) => live && setHtml(text),
        () => undefined,
      )
    return () => {
      live = false
    }
  }, [mailboxId])
  return html === null ? null : (
    <HtmlFrame className="mail-sign-frame" html={html} title="Signature" />
  )
}
