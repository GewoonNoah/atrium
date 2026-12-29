import { Minus, Plus, Printer } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type RefObject,
} from 'react'
import { openPdf, TextLayer, type PDFDocumentProxy } from '@/lib/pdfFile'
import { clamp } from '../thread-parts/format'
import { linkBoxes, pixelScale, type LinkBox, type Size } from './pdf'

const MAX_ZOOM = 5
const MIN_ZOOM = 0.3
/** How wide a page is at 100%, when the window has room for more. */
const WIDEST = 900
/** Below this a page has the full width of the screen, and never less. */
const PHONE = 600
const STEP = 1.4
/** The room above the first page, see viewer.css. */
const EDGE = 12
/** After the last movement of the fingers the pages are drawn again, sharp at their new size. */
const SETTLED = 200

const sheetWidth = (zoom: number): string => `calc(${zoom} * min(100%, ${WIDEST}px))`

interface Locked {
  give: (password: string) => void
  wrong: boolean
}

/** The pages of a PDF below each other. */
export function PdfPages({
  blob,
  name,
  onError,
  onReader,
}: {
  blob: Blob
  name: string
  onError: (text: string) => void
  /** Opens a reader that can print and search. */
  onReader?: () => void
}) {
  const [pdf, setPdf] = useState<{ doc: PDFDocumentProxy; size: Size } | null>(null)
  const [locked, setLocked] = useState<Locked | null>(null)
  const [current, setCurrent] = useState(1)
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
    const file = openPdf(blob, (give, wrong) => here && setLocked({ give, wrong }))
    file.ready
      .then(async (doc) => {
        const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 })
        if (here) setPdf({ doc, size: { width, height } })
      })
      .catch((e: unknown) => {
        if (here) failed.current(e instanceof Error ? e.message : 'Could not open this file')
      })
    return () => {
      here = false
      file.close()
    }
  }, [blob])

  // The arrows and Page Down scroll right away, unless somebody is on a button already.
  useEffect(() => {
    const box = scroller.current
    if (pdf && box && document.activeElement?.contains(box)) box.focus({ preventScroll: true })
  }, [pdf])

  const zoomTo = useCallback((next: number, x?: number, y?: number): void => {
    const box = scroller.current
    const pages = sheet.current
    if (!box || !pages) return
    const to = clamp(next, box.clientWidth < PHONE ? 1 : MIN_ZOOM, MAX_ZOOM)
    const atX = x ?? box.clientWidth / 2
    const atY = y ?? box.clientHeight / 2
    // The place in the pages under the fingers or the pointer, which stays there.
    const ratio = to / live.current
    const left = (box.scrollLeft + atX - pages.offsetLeft) * ratio
    const top = (box.scrollTop + atY - pages.offsetTop) * ratio
    live.current = to
    pages.style.width = sheetWidth(to)
    box.scrollLeft = left + pages.offsetLeft - atX
    box.scrollTop = top + pages.offsetTop - atY
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setZoom(to), SETTLED)
  }, [])

  const wholePage = (): void => {
    const box = scroller.current
    if (!box || !pdf || !width) return
    zoomTo(((box.clientHeight - 2 * EDGE) * pdf.size.width) / pdf.size.height / width)
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.target instanceof HTMLInputElement) return
      if (event.key === '+' || event.key === '=') zoomTo(live.current * STEP)
      else if (event.key === '-' || event.key === '_') zoomTo(live.current / STEP)
      else if (event.key === '0') zoomTo(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoomTo])

  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const resized = new ResizeObserver(([entry]) =>
      // Without the padding of the box.
      setWidth(Math.min(WIDEST, entry?.contentRect.width ?? 0)),
    )
    resized.observe(box)
    // Also the pinch of a touchpad, which comes as a wheel with Ctrl.
    const wheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const at = box.getBoundingClientRect()
      zoomTo(live.current * Math.exp(-e.deltaY * 0.0015), e.clientX - at.left, e.clientY - at.top)
    }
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
    box.addEventListener('wheel', wheel, { passive: false })
    box.addEventListener('touchstart', begin, { passive: true })
    box.addEventListener('touchmove', move, { passive: false })
    box.addEventListener('touchend', begin, { passive: true })
    box.addEventListener('touchcancel', begin, { passive: true })
    return () => {
      resized.disconnect()
      clearTimeout(timer.current)
      box.removeEventListener('wheel', wheel)
      box.removeEventListener('touchstart', begin)
      box.removeEventListener('touchmove', move)
      box.removeEventListener('touchend', begin)
      box.removeEventListener('touchcancel', begin)
    }
  }, [zoomTo])

  /** The page in the middle of the screen. */
  const follow = (): void => {
    const box = scroller.current
    if (!box) return
    const middle = box.scrollTop + box.clientHeight / 2
    const above = [...(sheet.current?.children ?? [])].filter(
      (page) => (page as HTMLElement).offsetTop <= middle,
    )
    setCurrent(Math.max(1, above.length))
  }

  return (
    <>
      <div
        ref={scroller}
        className="viewer-pages"
        role="document"
        aria-label={name}
        tabIndex={0}
        onScroll={follow}
      >
        <div ref={sheet} style={{ width: sheetWidth(zoom) }}>
          {pdf &&
            width > 0 &&
            Array.from({ length: pdf.doc.numPages }, (_, i) => (
              <Page
                key={i}
                doc={pdf.doc}
                number={i + 1}
                first={pdf.size}
                width={width * zoom}
                scroller={scroller}
              />
            ))}
        </div>
      </div>
      {!pdf &&
        (locked ? (
          <Password
            wrong={locked.wrong}
            onGive={(password) => {
              setLocked(null)
              locked.give(password)
            }}
          />
        ) : (
          <span className="spinner lightbox-spin" role="status" aria-label="Loading" />
        ))}
      {pdf && (
        <div className="lightbox-zoom viewer-pages-zoom">
          {pdf.doc.numPages > 1 && (
            <span className="viewer-pages-at">
              {current} / {pdf.doc.numPages}
            </span>
          )}
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom <= (width < PHONE ? 1 : MIN_ZOOM)}
            onClick={() => zoomTo(live.current / STEP)}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            className="zoom-level"
            aria-label={zoom === 1 ? 'Whole page' : 'Normal size'}
            title={zoom === 1 ? 'Whole page' : 'Normal size'}
            onClick={() => (zoom === 1 ? wholePage() : zoomTo(1))}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => zoomTo(live.current * STEP)}
          >
            <Plus size={16} />
          </button>
          {onReader && (
            <button
              type="button"
              aria-label="Print or search"
              title="Print or search"
              onClick={onReader}
            >
              <Printer size={16} />
            </button>
          )}
        </div>
      )}
    </>
  )
}

function Password({ wrong, onGive }: { wrong: boolean; onGive: (password: string) => void }) {
  const [text, setText] = useState('')
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => field.current?.focus(), [])
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (text) onGive(text)
  }
  return (
    <form className="viewer-card viewer-password" onSubmit={submit}>
      <b>This file has a password</b>
      <input
        ref={field}
        className="input"
        type="password"
        autoComplete="off"
        aria-label="Password"
        aria-invalid={wrong}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {wrong && <p role="alert">That is not the right password</p>}
      <button type="submit" className="btn primary" disabled={!text}>
        Open
      </button>
    </form>
  )
}

/** One page. Only those near the screen are drawn: a phone has little memory for pictures. */
function Page({
  doc,
  number,
  first,
  width,
  scroller,
}: {
  doc: PDFDocumentProxy
  number: number
  /** The size of the first page, until this one is read. */
  first: Size
  width: number
  scroller: RefObject<HTMLDivElement | null>
}) {
  const place = useRef<HTMLDivElement>(null)
  const paper = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [size, setSize] = useState(first)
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
      setSize({ width: size.width, height: size.height })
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

  // The text over the picture, to select and copy. It grows along with the page.
  useEffect(() => {
    const host = words.current
    if (!near || !host) return
    let layer: TextLayer | undefined
    let live = true
    const container = document.createElement('div')
    void doc
      .getPage(number)
      .then((page) => {
        if (!live) return
        layer = new TextLayer({
          textContentSource: page.streamTextContent(),
          container,
          viewport: page.getViewport({ scale: 1 }),
        })
        host.replaceChildren(container)
        return layer.render()
      })
      // The picture is there without it.
      .catch(() => undefined)
    return () => {
      live = false
      layer?.cancel()
      container.remove()
    }
  }, [near, doc, number])

  return (
    <div
      ref={place}
      className="viewer-page"
      role="group"
      aria-label={`Page ${number}`}
      style={
        {
          aspectRatio: size.width / size.height,
          '--total-scale-factor': width / size.width,
        } as CSSProperties
      }
    >
      <div ref={paper} />
      <div ref={words} className="viewer-words" />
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
