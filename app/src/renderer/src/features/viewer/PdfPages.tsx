import { Minus, Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { openPdf, type PDFDocumentProxy } from '@/lib/pdfFile'
import { clamp } from '../thread-parts/format'
import { linkBoxes, pixelScale, type LinkBox } from './pdf'

const MAX_ZOOM = 5
const STEP = 1.4
/** After the last movement of the fingers the pages are drawn again, sharp at their new size. */
const SETTLED = 200

/** The pages of a PDF below each other, for a browser that cannot show them in a frame. */
export function PdfPages({
  blob,
  name,
  onError,
}: {
  blob: Blob
  name: string
  onError: (text: string) => void
}) {
  const [pdf, setPdf] = useState<{ doc: PDFDocumentProxy; ratio: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  /** The zoom on the screen, which runs ahead of the one the pages are drawn at. */
  const live = useRef(1)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const failed = useRef(onError)
  useEffect(() => {
    failed.current = onError
  }, [onError])

  useEffect(() => {
    let here = true
    const file = openPdf(blob)
    file.ready
      .then(async (doc) => {
        const size = (await doc.getPage(1)).getViewport({ scale: 1 })
        if (here) setPdf({ doc, ratio: size.width / size.height })
      })
      .catch((e: unknown) => {
        if (here) failed.current(e instanceof Error ? e.message : 'Could not open this file')
      })
    return () => {
      here = false
      file.close()
    }
  }, [blob])

  const zoomTo = useCallback((next: number, x?: number, y?: number): void => {
    const box = scroller.current
    const pages = sheet.current
    if (!box || !pages) return
    const to = clamp(next, 1, MAX_ZOOM)
    const ratio = to / live.current
    const atX = x ?? box.clientWidth / 2
    const atY = y ?? box.clientHeight / 2
    const left = (box.scrollLeft + atX) * ratio - atX
    const top = (box.scrollTop + atY) * ratio - atY
    live.current = to
    pages.style.width = `${to * 100}%`
    box.scrollLeft = left
    box.scrollTop = top
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setZoom(to), SETTLED)
  }, [])

  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const resized = new ResizeObserver(() => setWidth(box.clientWidth))
    resized.observe(box)
    let pinch: { spread: number; zoom: number } | null = null
    const spread = (a: Touch, b: Touch): number =>
      Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    const begin = (e: TouchEvent): void => {
      const [a, b] = e.touches
      pinch = a && b ? { spread: spread(a, b) || 1, zoom: live.current } : null
    }
    const move = (e: TouchEvent): void => {
      const [a, b] = e.touches
      if (!pinch || !a || !b) return
      // Or the browser zooms Atrium itself.
      if (e.cancelable) e.preventDefault()
      const at = box.getBoundingClientRect()
      zoomTo(
        (pinch.zoom * spread(a, b)) / pinch.spread,
        (a.clientX + b.clientX) / 2 - at.left,
        (a.clientY + b.clientY) / 2 - at.top,
      )
    }
    box.addEventListener('touchstart', begin, { passive: true })
    box.addEventListener('touchmove', move, { passive: false })
    box.addEventListener('touchend', begin, { passive: true })
    box.addEventListener('touchcancel', begin, { passive: true })
    return () => {
      resized.disconnect()
      clearTimeout(timer.current)
      box.removeEventListener('touchstart', begin)
      box.removeEventListener('touchmove', move)
      box.removeEventListener('touchend', begin)
      box.removeEventListener('touchcancel', begin)
    }
  }, [zoomTo])

  return (
    <>
      <div
        ref={scroller}
        className="viewer-doc viewer-pages"
        role="document"
        aria-label={name}
        tabIndex={0}
      >
        <div ref={sheet}>
          {pdf &&
            width > 0 &&
            Array.from({ length: pdf.doc.numPages }, (_, i) => (
              <Page
                key={i}
                doc={pdf.doc}
                number={i + 1}
                ratio={pdf.ratio}
                width={width * zoom}
                scroller={scroller}
              />
            ))}
        </div>
      </div>
      {!pdf && <span className="spinner lightbox-spin" role="status" aria-label="Loading" />}
      {pdf && (
        <div className="lightbox-zoom viewer-pages-zoom">
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= 1}
            onClick={() => zoomTo(live.current / STEP)}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => zoomTo(live.current * STEP)}
          >
            <Plus size={16} />
          </button>
        </div>
      )}
    </>
  )
}

/** One page. Only those near the screen are drawn: a phone has little memory for pictures. */
function Page({
  doc,
  number,
  ratio: first,
  width,
  scroller,
}: {
  doc: PDFDocumentProxy
  number: number
  /** The shape of the first page, until this one is read. */
  ratio: number
  width: number
  scroller: RefObject<HTMLDivElement | null>
}) {
  const place = useRef<HTMLDivElement>(null)
  const paper = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [ratio, setRatio] = useState(first)
  const [links, setLinks] = useState<LinkBox[]>([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!place.current) return
    const seen = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting ?? false),
      { root: scroller.current, rootMargin: '50% 0px' },
    )
    seen.observe(place.current)
    return () => seen.disconnect()
  }, [scroller])

  useEffect(() => {
    const host = paper.current
    if (near || !host) return
    // Safari keeps the memory of a canvas for a while, unless it has no size.
    for (const canvas of host.querySelectorAll('canvas')) canvas.width = canvas.height = 0
    host.replaceChildren()
  }, [near])

  useEffect(() => {
    if (!near) return
    let live = true
    let stop: (() => void) | undefined
    const draw = async (): Promise<void> => {
      const page = await doc.getPage(number)
      if (!live) return
      const size = page.getViewport({ scale: 1 })
      setRatio(size.width / size.height)
      const viewport = page.getViewport({ scale: pixelScale(size, width, window.devicePixelRatio) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      const task = page.render({ canvas, viewport })
      stop = () => {
        task.cancel()
        canvas.width = canvas.height = 0
      }
      await task.promise
      if (!live) return
      stop = undefined
      const host = paper.current
      const old = host?.querySelector('canvas')
      host?.replaceChildren(canvas)
      if (old) old.width = old.height = 0
      setFailed(false)
      const found = await page.getAnnotations()
      if (live) setLinks(linkBoxes(found, size))
    }
    draw().catch(() => live && setFailed(true))
    return () => {
      live = false
      stop?.()
    }
  }, [near, doc, number, width])

  return (
    <div
      ref={place}
      className="viewer-page"
      role="group"
      aria-label={`Page ${number}`}
      style={{ aspectRatio: ratio }}
    >
      <div ref={paper} />
      {failed && <p>This page could not be shown.</p>}
      {near &&
        links.map((link, i) => (
          <a
            key={i}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={link.url}
            style={link.box}
          />
        ))}
    </div>
  )
}
