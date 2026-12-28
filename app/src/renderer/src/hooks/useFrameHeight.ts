import { useEffect, useRef, type RefObject } from 'react'

/** More than any mail that somebody reads; what is longer scrolls in its frame. */
const HIGHEST = 100_000

/**
 * Hears from a frame how high its HTML is (core/internal/fitframe). What is in there is of somebody
 * else, so only a number counts.
 */
export function useFrameHeight(
  onHeight?: (height: number) => void,
): RefObject<HTMLIFrameElement | null> {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    if (!onHeight) return
    const hear = (e: MessageEvent<unknown>): void => {
      if (!e.source || e.source !== frame.current?.contentWindow) return
      const height = (e.data as { height?: unknown } | null)?.height
      if (typeof height === 'number' && height > 0) onHeight(Math.min(height, HIGHEST))
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [onHeight])
  return frame
}
