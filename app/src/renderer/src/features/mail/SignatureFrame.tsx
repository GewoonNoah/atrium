import { useEffect, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import { HtmlFrame } from '@/components/HtmlFrame'
import { readHtml } from '@/lib/mailRich'
import { isWebVersion } from '@/lib/web'

const LOWEST = 64
const HIGHEST = 480

/** A signature with formatting, the way it goes out and as high as it is. */
export function SignatureFrame({ mailboxId, html }: { mailboxId: string; html?: string }) {
  const [height, setHeight] = useState<number>()
  return (
    <div className="mail-sign-show" style={{ height }}>
      <Frame mailboxId={mailboxId} />
      {html && <Measure html={html} onHeight={setHeight} />}
    </div>
  )
}

/** Nobody can ask the frame how high it is, so the same is laid out here, where it is not seen. */
function Measure({ html, onHeight }: { html: string; onHeight: (height: number) => void }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = host.current
    if (!el) return
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' })
    const sheet = new CSSStyleSheet()
    // What the core gives the page in the frame (frameLayout in api/mail.go).
    sheet.replaceSync(
      'div.page{padding:16px 20px;font:14px/1.5 system-ui,sans-serif;overflow-wrap:break-word}img{max-width:100%}td img,th img{max-width:max(100%,min(150px,25vw))}',
    )
    root.adoptedStyleSheets = [sheet]
    const doc = readHtml(html)
    // Only the frame gets something from the internet.
    doc.querySelectorAll('img:not([src^="data:"])').forEach((img) => img.removeAttribute('src'))
    const page = document.createElement('div')
    page.className = 'page'
    page.append(...doc.body.childNodes)
    root.replaceChildren(page)
    const watch = new ResizeObserver(() => {
      onHeight(Math.min(HIGHEST, Math.max(LOWEST, Math.ceil(page.offsetHeight) + 2)))
    })
    watch.observe(page)
    return () => watch.disconnect()
  }, [html, onHeight])
  return <div ref={host} className="mail-sign-measure" aria-hidden="true" inert />
}

function Frame({ mailboxId }: { mailboxId: string }) {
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
