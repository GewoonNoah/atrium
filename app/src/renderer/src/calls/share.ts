import type { ShareSource } from '@shared/ipc'

/** A list of screens and windows that Atrium shows itself, because the system has none. */
export interface Choice {
  sources: ShareSource[]
  /** Null when somebody rather shares nothing. */
  pick(id: string | null): void
}

/** Whether this browser or computer can share a screen. The browser of a phone cannot. */
export const canShare = (): boolean =>
  typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
  (!window.atrium || !!window.atrium.shareSources)

/**
 * Asks which screen or window to share. Null when nobody picked one. A browser asks that itself,
 * and so do some systems; for the others `show` puts a list on the screen, and takes it away again.
 */
export async function pickScreen(
  show: (choice: Choice | null) => void,
): Promise<MediaStream | null> {
  const sources = (await window.atrium?.shareSources?.()) ?? null
  if (sources) {
    const id = await new Promise<string | null>((pick) => show({ sources, pick }))
    show(null)
    if (!id) return null
    await window.atrium?.chooseShare?.(id)
  }
  let screen: MediaStream
  try {
    screen = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { max: 1920 },
        height: { max: 1080 },
        frameRate: { ideal: 15, max: 30 },
      },
      audio: false,
    })
  } catch (error) {
    // Closing the list of the browser or the system without a choice.
    const name = error instanceof DOMException ? error.name : ''
    if (!sources && (name === 'NotAllowedError' || name === 'AbortError')) return null
    throw error
  }
  // Text has to stay sharp, also when the line is slow.
  for (const track of screen.getVideoTracks()) track.contentHint = 'detail'
  return screen
}
