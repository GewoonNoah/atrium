import { AppWindow, X } from 'lucide-react'
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { placeQuery } from '@/lib/page'
import {
  closePane,
  evenPanes,
  focusPane,
  MIN_PANE,
  moveBorder,
  openPanes,
  saveBorders,
  useSplit,
  type Pane,
} from '@/lib/split'
import { hasPageWindow, openInWindow } from './chatActions'
import { placeLabel } from './placeTitle'

/** How far an arrow key moves a border, as a part of the window. */
const STEP = 0.02

/**
 * The pages beside each other in this window (lib/split.ts). `hidden`: the page of the window lies
 * over them for a while. They stay loaded then, so nothing that somebody was doing there is lost.
 */
export function Split({ hidden }: { hidden: boolean }) {
  const { panes, focused } = useSplit()
  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(() => window.innerWidth)
  const [dragging, setDragging] = useState(false)
  const there = panes.length > 0

  useEffect(() => {
    const el = root.current
    if (!el) return
    const size = new ResizeObserver(() => setWidth(el.clientWidth || window.innerWidth))
    size.observe(el)
    return () => size.disconnect()
  }, [there])

  // The page of a web mailbox lies above the window and follows its pane, also when that only moves.
  useLayoutEffect(() => {
    for (const frame of root.current?.querySelectorAll('iframe') ?? [])
      frame.contentWindow?.dispatchEvent(new Event('resize'))
  }, [panes, focused, hidden, width])

  if (!there) return null
  const open = openPanes({ panes, focused })
  const crowded = width < open.length * MIN_PANE
  const front = open.find((p) => p.id === focused) ?? open[0]
  const total = open.reduce((sum, p) => sum + p.size, 0)
  const shown = open.length > 0 && !hidden
  const column = (pane: Pane): CSSProperties => ({ gridColumn: open.indexOf(pane) + 1 })

  return (
    <div
      ref={root}
      className={['split', !shown && 'away', dragging && 'dragging'].filter(Boolean).join(' ')}
      style={{
        gridTemplateColumns: open
          .map((p) => `minmax(0, ${crowded ? 1 : p.size / total}fr)`)
          .join(' '),
      }}
    >
      {open.map((pane) => (
        <PaneHead key={pane.id} pane={pane} front={pane === front} style={column(pane)} />
      ))}
      {panes.map((pane) => {
        const out = pane.leaving || (crowded && pane !== front)
        return (
          <iframe
            key={pane.id}
            className={`split-page${out ? ' out' : ''}`}
            title={pane.title || placeLabel(pane.place.view)}
            src={`${location.pathname}?${placeQuery(pane.id, pane.start)}`}
            style={pane.leaving || crowded ? { gridColumn: '1 / -1' } : column(pane)}
          />
        )
      })}
      {!crowded &&
        open.slice(0, -1).map((pane) => (
          <Fragment key={pane.id}>
            <Border pane={pane} at={endOf(open, pane.id)} width={width} onDrag={setDragging} />
          </Fragment>
        ))}
    </div>
  )
}

/** Where a pane ends, as a part of the window. */
function endOf(open: Pane[], id: string): number {
  const size = (panes: Pane[]): number => panes.reduce((sum, p) => sum + p.size, 0)
  return size(open.slice(0, open.findIndex((p) => p.id === id) + 1)) / size(open)
}

function PaneHead({ pane, front, style }: { pane: Pane; front: boolean; style: CSSProperties }) {
  const title = pane.title || placeLabel(pane.place.view)
  return (
    <header className={`split-head${front ? ' front' : ''}`} style={style}>
      <button
        type="button"
        className="split-title"
        aria-current={front || undefined}
        onClick={() => focusPane(pane.id)}
      >
        <span className="truncate">
          <bdi>{title}</bdi>
        </span>
      </button>
      {hasPageWindow() && (
        <button
          type="button"
          className="split-btn"
          aria-label={`Open ${title} in own window`}
          title="Open in own window"
          onClick={() => {
            if (closePane(pane.id)) openInWindow(pane.place)
          }}
        >
          <AppWindow size={14} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="split-btn"
        aria-label={`Close ${title}`}
        title="Close"
        onClick={() => closePane(pane.id)}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </header>
  )
}

/** The border after a pane, which moves with the pointer or the arrow keys. */
function Border({
  pane,
  at,
  width,
  onDrag,
}: {
  pane: Pane
  /** Where it is, as a part of the window. */
  at: number
  width: number
  onDrag: (on: boolean) => void
}) {
  const from = useRef<number | null>(null)
  const move = (by: number): void => moveBorder(pane.id, by, MIN_PANE / width)
  const end = (): void => {
    if (from.current === null) return
    from.current = null
    onDrag(false)
    saveBorders()
  }
  return (
    <div
      className="split-border"
      role="separator"
      aria-orientation="vertical"
      aria-label="Border between two pages"
      aria-valuenow={Math.round(at * 100)}
      tabIndex={0}
      style={{ left: `${at * 100}%` }}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        from.current = e.clientX - at * width
        // A frame takes the pointer, so the frames let it through meanwhile.
        onDrag(true)
      }}
      onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
        if (from.current === null) return
        // From where it is now, so past the smallest size it waits until the pointer is back at it.
        const now = endOf(openPanes(useSplit.getState()), pane.id)
        move((e.clientX - from.current) / width - now)
      }}
      onPointerUp={end}
      onLostPointerCapture={end}
      onDoubleClick={evenPanes}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        move(e.key === 'ArrowLeft' ? -STEP : STEP)
        saveBorders()
      }}
    />
  )
}
