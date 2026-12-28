import { useEffect, useRef, type RefObject } from 'react'
import { haptic, hapticOnRelease } from '@/lib/haptics'
import { createTouchPull, createWheelPull } from '@/lib/pullToRefresh'

/**
 * Scrolling up at the top of a list gets what is new, with a wheel, a trackpad or a finger. `mark`
 * is the first thing in the list: it opens above the rest as far as the finger pulls.
 */
export function usePullToRefresh(
  scroller: RefObject<HTMLElement | null>,
  mark: RefObject<HTMLElement | null>,
  onRefresh: () => void,
): void {
  const refresh = useRef(onRefresh)
  useEffect(() => {
    refresh.current = onRefresh
  })

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const atTop = (): boolean => el.scrollTop <= 0
    const wheelPull = createWheelPull()
    let wasReady = false
    const pull = createTouchPull({
      move(offset, ready) {
        if (ready !== wasReady && offset > 0) haptic() // Letting go counts from here.
        wasReady = ready
        const shown = mark.current
        if (!shown) return
        shown.style.setProperty('--pull', `${offset}px`)
        shown.style.setProperty('--turn', `${offset * 3}deg`)
        shown.classList.toggle('held', offset > 0)
        shown.classList.toggle('ready', ready)
      },
      done() {
        hapticOnRelease()
        refresh.current()
      },
    })

    const wheel = (event: WheelEvent): void => {
      if (wheelPull(event, atTop())) refresh.current()
    }
    const start = (event: TouchEvent): void => {
      const [finger, second] = event.touches
      if (!finger || second) pull.cancel()
      else pull.down(finger.clientX, finger.clientY, atTop())
    }
    const move = (event: TouchEvent): void => {
      const finger = event.touches[0]
      if (!finger) return
      // The browser is scrolling already.
      if (!event.cancelable) pull.cancel()
      else if (pull.move(finger.clientX, finger.clientY)) event.preventDefault()
    }
    el.addEventListener('wheel', wheel, { passive: true })
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', pull.up)
    el.addEventListener('touchcancel', pull.cancel)
    return () => {
      pull.cancel()
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', pull.up)
      el.removeEventListener('touchcancel', pull.cancel)
    }
  }, [scroller, mark])
}
