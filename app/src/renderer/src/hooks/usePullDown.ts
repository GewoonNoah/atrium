import { useRef, type PointerEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { createSpeed, glide, lessMotion } from '@/lib/glide'
import { haptic } from '@/lib/haptics'
import { placeAfterPull } from '@/lib/panelPull'

/** A finger that moves less than this taps. */
const TAP = 6

/** How far below its place a panel is on the screen, also while it moves. */
const dropOf = (el: HTMLElement): number =>
  parseFloat(getComputedStyle(el).translate.split(' ')[1] ?? '') || 0

export interface PullSize {
  high: boolean
  onChange: (high: boolean) => void
}

/**
 * For the grip of a panel at the bottom: the panel follows the finger, and closes when let go.
 * With `size` it can also be pulled up. Its styles then say how low (`min-height`) and how high
 * (`max-height`) it goes.
 */
export function usePullDown(
  panel: RefObject<HTMLElement | null>,
  onClose: () => void,
  size?: PullSize,
) {
  const pull = useRef<{
    y: number
    start: number
    low: number
    high: number
  } | null>(null)
  const pulled = useRef(false)
  const speed = useRef(createSpeed())
  const settling = useRef<Animation | null>(null)
  /** On its way out: a finger cannot take it any more. */
  const leaving = useRef(false)

  const move = (down: number): void => {
    const from = pull.current
    const el = panel.current
    if (!from || !el) return
    const height = from.start - down
    if (size) el.style.height = `${Math.max(from.low, height)}px`
    el.style.translate = height < from.low ? `0 ${from.low - height}px` : 'none'
  }

  /** From where the finger left it to its place. `pace` is the speed of the finger, down is plus. */
  const settle = (high: boolean, pace = 0): void => {
    const el = panel.current
    if (!el) return
    const from = el.offsetHeight
    const drop = dropOf(el)
    if (size && size.high !== high) flushSync(() => size.onChange(high))
    el.style.height = ''
    el.style.translate = 'none'
    const to = el.offsetHeight
    if ((from === to && drop === 0) || lessMotion()) return
    const { ms, easing } = glide(from - to - drop, pace)
    settling.current = el.animate(
      {
        ...(from !== to && { height: [`${from}px`, `${to}px`] }),
        ...(drop !== 0 && { translate: [`0 ${drop}px`, '0 0'] }),
      },
      { duration: ms, easing },
    )
  }

  /** A panel over the page slides out before it closes; one in the page makes room at once. */
  const leave = (pace: number): void => {
    const el = panel.current
    if (!el) return
    const behind = el.closest('.scrim') ?? el.parentElement?.querySelector('.bottom-sheet-scrim')
    if (!behind || lessMotion()) return onClose()
    leaving.current = true
    const drop = dropOf(el)
    const way = el.offsetHeight - drop
    const { ms, easing } = glide(way, pace)
    const timing = { duration: ms, easing, fill: 'forwards' } as const
    const out = el.animate({ translate: [`0 ${drop}px`, `0 ${el.offsetHeight}px`] }, timing)
    const fade = behind.animate({ backgroundColor: 'transparent' }, timing)
    out.onfinish = () => {
      leaving.current = false
      // Something else can have closed it meanwhile.
      if (!el.isConnected) return
      onClose()
      // Some stay open, such as while they send: those go back to their place.
      requestAnimationFrame(() => {
        if (!el.isConnected) return
        el.style.translate = `0 ${el.offsetHeight}px`
        out.cancel()
        fade.cancel()
        settle(!!size?.high)
      })
    }
  }

  return {
    onPointerDown: (event: PointerEvent): void => {
      const el = panel.current
      if (!el || leaving.current) return
      // It can still be on its way to its place: the finger takes it from where it is.
      const start = el.offsetHeight - dropOf(el)
      const moves = settling.current?.playState === 'running'
      settling.current?.cancel()
      const style = getComputedStyle(el)
      const low = size ? parseFloat(style.minHeight) || start : el.offsetHeight
      const high = size ? Math.max(low, parseFloat(style.maxHeight) || start) : start
      pull.current = { y: event.clientY, start, low, high }
      speed.current.start(event.timeStamp, event.clientY)
      pulled.current = false
      if (moves) move(0)
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: PointerEvent): void => {
      if (!pull.current) return
      speed.current.add(event.timeStamp, event.clientY)
      const down = event.clientY - pull.current.y
      if (Math.abs(down) > TAP) pulled.current = true
      move(down)
    },
    onPointerUp: (event: PointerEvent): void => {
      const from = pull.current
      if (!from) return
      pull.current = null
      // A tap is for onClick.
      if (size && !pulled.current) return settle(size.high)
      const pace = speed.current.now(event.timeStamp)
      const place = placeAfterPull({ ...from, down: event.clientY - from.y, speed: pace })
      if (place === 'closed' || (size && size.high !== (place === 'high'))) haptic()
      if (place === 'closed') leave(pace)
      else settle(place === 'high', pace)
    },
    onPointerCancel: (): void => {
      if (!pull.current) return
      pull.current = null
      settle(!!size?.high)
    },
    onClick: (): void => {
      // The click that ends a pull is not a tap. One of a keyboard or screen reader is.
      if (size && !pulled.current) settle(!size.high)
      pulled.current = false
    },
  }
}
