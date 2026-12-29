import { Tick } from '@/components/Tick'
import type { LucideIcon } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { glide, setGlide, shiftOf } from '@/lib/glide'
import { createRowSwipe, type Direction } from '@/lib/touchSwipe'

export interface SwipeAction {
  id: string
  /** One word, because the button is narrow. */
  label: string
  icon: LucideIcon
  run: () => void
  /** The row goes out of the list, so after a long swipe it slides away first. */
  leaves?: boolean
}

/** Beside the row, from the edge of the screen inwards. A long swipe does the first. */
export type SwipeSides = Record<Direction, SwipeAction[]>

interface Swipeable {
  /** On the .row-wrap around the row. */
  props: {
    ref: RefObject<HTMLDivElement | null>
    onPointerDown: (event: PointerEvent) => void
    onPointerMove: (event: PointerEvent) => void
    onPointerUp: (event: PointerEvent) => void
    onPointerCancel: () => void
  }
  /** In front of the row in the .row-wrap. */
  buttons: ReactNode
}

/** As wide as in the styles. */
const BUTTON = 76

/** One row at a time has its buttons open. */
let closeOther: (() => void) | null = null

/** Swiping a row in a list with a finger, as in WhatsApp. `sides` is asked when a swipe begins. */
export function useSwipeActions(sides: () => SwipeSides | null): Swipeable {
  const wrap = useRef<HTMLDivElement>(null)
  const latest = useRef(sides)
  useEffect(() => {
    latest.current = sides
  })
  const [shown, setShown] = useState<{ side: Direction; actions: SwipeAction[] } | null>(null)
  const [swipe] = useState(() => {
    let now: SwipeSides | null = null
    let side: Direction | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopWatching: (() => void) | undefined
    /** The first action is on its way, so a finger does not take the row any more. */
    let leaving = false

    const place = (): number => shiftOf(wrap.current?.querySelector(':scope > .row'))
    /** Gives back how long it takes to get there, in ms. */
    const paint = (offset: number, full: boolean, held: boolean, speed = 0): number => {
      const el = wrap.current
      if (!el) return 0
      const way = held ? null : glide(offset - place(), speed)
      if (way) setGlide(el, way)
      el.style.setProperty('--swipe', `${offset}px`)
      el.classList.add('swiping')
      el.classList.toggle('swipe-held', held)
      el.classList.toggle('swipe-full', full)
      return way?.ms ?? 0
    }
    const clear = (): void => {
      wrap.current?.classList.remove('swiping', 'swipe-held', 'swipe-full')
      wrap.current?.style.removeProperty('--swipe')
      side = null
      leaving = false
      setShown(null)
    }
    /** Shuts it when something else is touched or the list moves; that touch does nothing more. */
    const watch = (): void => {
      if (stopWatching) return
      if (closeOther !== row.close) closeOther?.()
      closeOther = row.close
      const inside = (event: Event): boolean =>
        !!wrap.current?.contains(event.target as Node) &&
        !!(event.target as Element).closest('.swipe-actions')
      let touched = false
      const down = (event: Event): void => {
        // It was shut by the touch before this one, which is over now.
        if (!row.isOpen()) return stop()
        touched = !inside(event)
        // On the row itself the finger can also be about to swipe it shut.
        if (touched && !wrap.current?.contains(event.target as Node)) row.close()
      }
      const click = (event: Event): void => {
        if (inside(event) || !touched) return
        event.preventDefault()
        event.stopPropagation()
        row.close()
        stop()
      }
      const scroll = (): void => row.close()
      const stop = (): void => {
        document.removeEventListener('pointerdown', down, true)
        document.removeEventListener('click', click, true)
        document.removeEventListener('scroll', scroll, true)
        if (stopWatching === stop) stopWatching = undefined
        if (closeOther === row.close) closeOther = null
      }
      document.addEventListener('pointerdown', down, true)
      document.addEventListener('click', click, true)
      document.addEventListener('scroll', scroll, true)
      stopWatching = stop
    }

    const row = createRowSwipe({
      room: (direction) => (now?.[direction].length ?? 0) * BUTTON,
      width: () => wrap.current?.clientWidth ?? 0,
      place: () => (side ? place() : 0),
      move(offset, full, held, speed) {
        clearTimeout(timer)
        const next = offset === 0 ? side : offset < 0 ? 'left' : 'right'
        if (next && next !== side) {
          side = next
          setShown({ side: next, actions: now?.[next] ?? [] })
        }
        if (!side) return
        const ms = paint(offset, full, held, speed)
        if (held) return
        // The click that shuts it can still be on its way, so watching goes on until the next touch.
        if (offset !== 0) watch()
        else timer = setTimeout(clear, ms)
      },
      done(direction, speed) {
        const action = now?.[direction][0]
        stopWatching?.()
        clearTimeout(timer)
        const width = wrap.current?.clientWidth ?? 0
        const to = action?.leaves ? (direction === 'left' ? -width : width) : 0
        const ms = paint(to, true, false, speed)
        leaving = true
        if (!action?.leaves) action?.run()
        timer = setTimeout(() => {
          if (action?.leaves) action.run()
          clear()
        }, ms)
      },
    })
    return {
      ...row,
      down(event: PointerEvent) {
        if (leaving) return
        // One that is still closing keeps its buttons: the finger can take it from there.
        if (!row.isOpen() && !side) now = latest.current()
        if (now) row.down(event)
      },
      end() {
        clearTimeout(timer)
        stopWatching?.()
      },
    }
  })
  useEffect(() => () => swipe.end(), [swipe])

  const press = useCallback(
    (action: SwipeAction): void => {
      swipe.close()
      action.run()
    },
    [swipe],
  )

  return {
    props: {
      ref: wrap,
      onPointerDown: swipe.down,
      onPointerMove: swipe.move,
      onPointerUp: swipe.up,
      onPointerCancel: swipe.cancel,
    },
    buttons: shown && (
      <div
        className={`swipe-actions ${shown.side}`}
        style={{ '--n': shown.actions.length } as CSSProperties}
      >
        {shown.actions.map((action, i) => (
          <button
            key={action.id}
            type="button"
            tabIndex={-1}
            style={{ '--i': i + 1, zIndex: shown.actions.length - i } as CSSProperties}
            onClick={() => press(action)}
          >
            <span>
              <action.icon size={20} aria-hidden="true" />
              {action.label}
            </span>
            <Tick />
          </button>
        ))}
      </div>
    ),
  }
}
