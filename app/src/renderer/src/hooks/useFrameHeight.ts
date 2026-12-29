import { useEffect, useRef, type RefObject } from 'react'

/** More than any mail that somebody reads; what is longer scrolls in its frame. */
const HIGHEST = 100_000

/** What a message of a frame says; anything else in it does not count. */
export function readFrame(data: unknown): { height?: number; escape?: true } {
  const { height, escape } = (data ?? {}) as { height?: unknown; escape?: unknown }
  if (escape === true) return { escape }
  return typeof height === 'number' && height > 0 ? { height: Math.min(height, HIGHEST) } : {}
}

/**
 * Hears from a frame how high its HTML is, and that Escape was pressed in it (core/internal/fitframe).
 * After a click in a mail the keys go to its frame, so Escape is pressed again on the frame itself.
 * What is in there is of somebody else, so only a number and that one key count.
 */
export function useFrameHeight(
  onHeight?: (height: number) => void,
): RefObject<HTMLIFrameElement | null> {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const hear = (e: MessageEvent<unknown>): void => {
      if (!e.source || e.source !== frame.current?.contentWindow) return
      const { height, escape } = readFrame(e.data)
      if (height) onHeight?.(height)
      // Not when the focus went elsewhere in the meantime.
      if (escape && document.activeElement === frame.current)
        frame.current.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [onHeight])
  return frame
}
