import { Minus, Plus, RotateCw } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import { createSpeed, FLICK, glide, lessMotion, stretch } from '@/lib/glide'
import { haptic } from '@/lib/haptics'
import { StageError } from './StageError'
import { FIT, MAX_ZOOM, MIN_ZOOM, hold, turnedScale, zoomAt, type Box, type View } from './view'

const STEP = 1.4
/** How far a finger goes sideways before it means the next photo. */
const SWIPE = 60
/** A finger that moves less than this has no direction yet. */
const SLOP = 8
/** The next photo waits for the last one to be gone, so that is quick. */
const LEAVE_MS = 200
/** How far aside the next photo begins. */
const ENTER = 90

/** Set by a swipe, for the photo that comes in its place: from the right is 1. */
let comesFrom: 0 | 1 | -1 = 0

/** A photo that is there within this time needs no spinner. */
const SPINNER_AFTER = 150

interface Props {
  src: string
  /** A small version that is here already, to look at while the photo loads. */
  preview?: string
  /** The size of the photo, so the preview stands exactly where the photo comes. */
  width?: number
  height?: number
  name: string
  onBackdrop: () => void
  onSwipe?: (delta: 1 | -1) => void
  /** Whether there is one that way. Without it the photo comes back. */
  canSwipe?: (delta: 1 | -1) => boolean
  onSave?: () => void
}

interface Gesture {
  x: number
  y: number
  from: View
  /** Distance between two fingers at the start, or 0 for one. */
  spread: number
}

export function ImageStage(props: Props) {
  const { src, preview, width, height, name, onBackdrop, onSwipe, canSwipe, onSave } = props
  const [view, setView] = useState<View>(FIT)
  const [turn, setTurn] = useState(0)
  const [fit, setFit] = useState(1)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [dragging, setDragging] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const fingers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<Gesture | null>(null)
  const moved = useRef(false)
  /** How far a finger pulled the photo aside, and whether it goes sideways at all. */
  const aside = useRef(0)
  const sideways = useRef<boolean | null>(null)
  const speed = useRef(createSpeed())
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(leaving.current), [])

  // The next photo comes from the side that the last one made room on.
  useLayoutEffect(() => {
    const from = comesFrom
    comesFrom = 0
    if (!from || lessMotion()) return
    const { ms, easing } = glide(ENTER)
    for (const pic of stage.current?.querySelectorAll('img') ?? [])
      pic.animate({ translate: [`${from * ENTER}px`, '0px'] }, { duration: ms, easing })
  }, [])

  /** On the photo and its small version, next to the zoom that React sets. */
  const shift = (to: number, transition = 'none'): void => {
    aside.current = to
    for (const pic of stage.current?.querySelectorAll('img') ?? []) {
      pic.style.transition = transition
      pic.style.translate = `${to}px`
    }
  }
  const putBack = (pace = 0): void => {
    sideways.current = null
    if (aside.current === 0) return
    const { ms, easing } = glide(-aside.current, pace)
    shift(0, `translate ${ms}ms ${easing}`)
    // Zooming has a transition of its own, in the styles.
    for (const pic of stage.current?.querySelectorAll('img') ?? [])
      pic.addEventListener('transitionend', () => pic.style.removeProperty('transition'), {
        once: true,
      })
  }
  // The first one stays: swapping it while the photo loads would flash.
  const [small] = useState(preview)
  const [late, setLate] = useState(false)

  // A photo that is in memory already is sharp from the first frame.
  useLayoutEffect(() => {
    if (img.current?.complete && img.current.naturalWidth > 0) setState('ready')
  }, [attempt])
  useEffect(() => {
    if (state !== 'loading') return
    const timer = setTimeout(() => setLate(true), SPINNER_AFTER)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [state])

  const boxes = useCallback((): { picture: Box; stage: Box } => {
    const pic = img.current
    const box = stage.current
    const side = turn % 180 !== 0
    const width = (pic?.offsetWidth ?? 0) * fit
    const height = (pic?.offsetHeight ?? 0) * fit
    return {
      picture: side ? { width: height, height: width } : { width, height },
      stage: { width: box?.clientWidth ?? 0, height: box?.clientHeight ?? 0 },
    }
  }, [turn, fit])

  const move = useCallback(
    (change: (v: View) => View) => {
      const { picture, stage } = boxes()
      setView((v) => hold(change(v), picture, stage))
    },
    [boxes],
  )
  const middle = (at: { x: number; y: number }): { x: number; y: number } => {
    const box = stage.current?.getBoundingClientRect()
    return box
      ? { x: at.x - box.left - box.width / 2, y: at.y - box.top - box.height / 2 }
      : { x: 0, y: 0 }
  }
  const zoomBy = useCallback(
    (factor: number, point = { x: 0, y: 0 }) => move((v) => zoomAt(v, v.scale * factor, point)),
    [move],
  )
  /** One pixel of the photo on one pixel of the page. */
  const actual = useCallback(
    (point = { x: 0, y: 0 }) => {
      const pic = img.current
      const full = pic?.offsetWidth ? pic.naturalWidth / (pic.offsetWidth * fit) : 1
      // A photo that already fits in full still gets closer.
      move((v) => zoomAt(v, full > 1.05 ? full : 2.5, point))
    },
    [move, fit],
  )

  const refit = useCallback((turn: number) => {
    const pic = img.current
    const box = stage.current
    setFit(
      pic && box && turn % 180 !== 0
        ? turnedScale(
            { width: pic.offsetWidth, height: pic.offsetHeight },
            { width: pic.naturalWidth, height: pic.naturalHeight },
            { width: box.clientWidth, height: box.clientHeight },
          )
        : 1,
    )
  }, [])
  const rotate = useCallback(() => {
    setView(FIT)
    setTurn(turn + 90)
    refit(turn + 90)
  }, [turn, refit])

  // The details beside it, or another size of the window, leave a photo on its side less room.
  useEffect(() => {
    const box = stage.current
    if (!box || turn % 180 === 0) return
    const watch = new ResizeObserver(() => refit(turn))
    watch.observe(box)
    return () => watch.disconnect()
  }, [turn, refit])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === '+' || event.key === '=') zoomBy(STEP)
      else if (event.key === '-' || event.key === '_') zoomBy(1 / STEP)
      else if (event.key === '0') setView(FIT)
      else if (event.key === '1') actual()
      else if (event.key === 'r' || event.key === 'R') rotate()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoomBy, actual, rotate])

  const onWheel = (event: ReactWheelEvent): void => {
    zoomBy(Math.exp(-event.deltaY * 0.0015), middle({ x: event.clientX, y: event.clientY }))
  }

  /** Starts over from where the fingers are now, so lifting one of two does not make it jump. */
  const begin = (): void => {
    const [a, b] = [...fingers.current.values()]
    gesture.current = a
      ? {
          x: b ? (a.x + b.x) / 2 : a.x,
          y: b ? (a.y + b.y) / 2 : a.y,
          from: view,
          spread: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
        }
      : null
  }
  const onPointerDown = (event: ReactPointerEvent): void => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return
    if (leaving.current) return
    if (fingers.current.size === 0) moved.current = false
    // A second finger zooms.
    else putBack()
    sideways.current = null
    speed.current.start(event.timeStamp, event.clientX)
    fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    begin()
    if (view.scale > 1 || fingers.current.size > 1) {
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragging(true)
    }
  }
  const onPointerMove = (event: ReactPointerEvent): void => {
    if (!fingers.current.has(event.pointerId)) return
    fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const g = gesture.current
    const [a, b] = [...fingers.current.values()]
    if (!g || !a) return
    const x = b ? (a.x + b.x) / 2 : a.x
    const y = b ? (a.y + b.y) / 2 : a.y
    if (Math.abs(x - g.x) + Math.abs(y - g.y) > 4) moved.current = true
    if (b && g.spread) {
      moved.current = true
      const factor = Math.hypot(a.x - b.x, a.y - b.y) / g.spread
      move(() => {
        const v = zoomAt(g.from, g.from.scale * factor, middle({ x: g.x, y: g.y }))
        return { ...v, x: v.x + x - g.x, y: v.y + y - g.y }
      })
    } else if (g.from.scale > 1) {
      move(() => ({ ...g.from, x: g.from.x + x - g.x, y: g.from.y + y - g.y }))
    } else if (onSwipe && event.pointerType !== 'mouse') {
      const dx = x - g.x
      speed.current.add(event.timeStamp, event.clientX)
      if (sideways.current === null && Math.hypot(dx, y - g.y) > SLOP) {
        sideways.current = Math.abs(dx) > Math.abs(y - g.y)
        // Without this the photo would jump over the first bit.
        g.x += Math.sign(dx) * SLOP
      }
      if (!sideways.current) return
      const way = x - g.x
      const free = canSwipe?.(way < 0 ? 1 : -1) ?? true
      shift(free ? way : Math.sign(way) * stretch(Math.abs(way), 80))
    }
  }
  const onPointerUp = (event: ReactPointerEvent): void => {
    if (!fingers.current.delete(event.pointerId)) return
    const way = aside.current
    if (sideways.current && way !== 0) {
      const pace = speed.current.now(event.timeStamp)
      const delta = way < 0 ? 1 : -1
      const far =
        Math.abs(pace) > FLICK ? Math.sign(pace) === Math.sign(way) : Math.abs(way) > SWIPE
      if (event.type === 'pointerup' && far && (canSwipe?.(delta) ?? true)) {
        haptic()
        const to = -delta * (stage.current?.clientWidth ?? 0)
        const { ms, easing } = glide(to - way, pace)
        const quick = lessMotion() ? 0 : Math.min(ms, LEAVE_MS)
        shift(to, `translate ${quick}ms ${easing}`)
        leaving.current = setTimeout(() => {
          leaving.current = undefined
          comesFrom = delta
          onSwipe?.(delta)
          // A video does not ask for it.
          setTimeout(() => (comesFrom = 0), 100)
        }, quick)
      } else putBack(pace)
    }
    begin()
    if (fingers.current.size === 0) setDragging(false)
  }

  if (state === 'error')
    return (
      <StageError
        text="This photo could not be loaded."
        onRetry={() => {
          setAttempt((n) => n + 1)
          setState('loading')
        }}
        onSave={onSave}
      />
    )
  return (
    <div
      ref={stage}
      className={`lightbox-stage picture ${view.scale > 1 ? 'zoomed' : ''} ${dragging ? 'dragging' : ''}`}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={(e) => e.target === e.currentTarget && !moved.current && onBackdrop()}
    >
      {state === 'loading' && small && (
        <img
          className={`lightbox-preview ${width && height ? 'sized' : ''}`}
          src={small}
          style={width && height ? { width, height } : undefined}
          alt=""
          draggable={false}
        />
      )}
      {state === 'loading' && late && (
        <span className="spinner lightbox-spin" role="status" aria-label="Loading" />
      )}
      <img
        key={attempt}
        ref={img}
        className={state === 'loading' ? 'coming' : ''}
        src={src}
        alt={name}
        draggable={false}
        style={{
          transform: `translate(${view.x}px, ${view.y}px) rotate(${turn}deg) scale(${view.scale * fit})`,
        }}
        onLoad={() => setState('ready')}
        onError={() => setState('error')}
        onDoubleClick={(e) =>
          view.scale > 1 ? setView(FIT) : actual(middle({ x: e.clientX, y: e.clientY }))
        }
      />
      {state === 'ready' && (
        <div className="lightbox-zoom">
          <button type="button" aria-label="Rotate" title="Rotate (R)" onClick={rotate}>
            <RotateCw size={16} />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={view.scale <= MIN_ZOOM}
            onClick={() => zoomBy(1 / STEP)}
          >
            <Minus size={16} />
          </button>
          <button
            type="button"
            className="zoom-level"
            aria-label={view.scale === 1 ? 'Actual size' : 'Fit to window'}
            title={view.scale === 1 ? 'Actual size' : 'Fit to window'}
            onClick={() => (view.scale === 1 ? actual() : setView(FIT))}
          >
            {Math.round(view.scale * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={view.scale >= MAX_ZOOM}
            onClick={() => zoomBy(STEP)}
          >
            <Plus size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
