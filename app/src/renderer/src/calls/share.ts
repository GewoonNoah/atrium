import type { ShareSource } from '@shared/ipc'
import { read } from './picture'

/** Windows now and then starts a screen that never gives a picture. Longer the second time, for a slow computer. */
const FIRST_PICTURE_MS = [2000, 4000]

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
  // Names are there at once; pictures of all windows can take seconds, so those come after.
  const sources = (await window.atrium?.shareSources?.(false)) ?? null
  if (!sources) return open(false)
  let picked = false
  const id = await new Promise<string | null>((pick) => {
    show({ sources, pick })
    void withPictures(sources).then(
      (all) => !picked && show({ sources: all, pick }),
      // Without pictures there still is a list to pick from.
      () => undefined,
    )
  })
  picked = true
  show(null)
  if (!id) return null
  for (const wait of FIRST_PICTURE_MS) {
    await window.atrium?.chooseShare?.(id)
    const screen = await open(true)
    if (screen && (await givesPicture(screen, wait))) return screen
    for (const track of screen?.getTracks() ?? []) track.stop()
  }
  throw new Error('The screen gives no picture')
}

/** The same list with a picture of each. What was missing before comes last, so nothing moves. */
async function withPictures(sources: ShareSource[]): Promise<ShareSource[]> {
  const later = new Map((await window.atrium?.shareSources?.(true))?.map((s) => [s.id, s]))
  const known = sources.map((s) => ({ ...s, picture: later.get(s.id)?.picture ?? '' }))
  for (const s of sources) later.delete(s.id)
  return [...known, ...later.values()]
}

async function open(picked: boolean): Promise<MediaStream | null> {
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
    if (!picked && (name === 'NotAllowedError' || name === 'AbortError')) return null
    throw error
  }
  // Text has to stay sharp, also when the line is slow.
  for (const track of screen.getVideoTracks()) track.contentHint = 'detail'
  return screen
}

/** Whoever reads after this gets the same picture again, also when nothing moves. */
async function givesPicture(stream: MediaStream, wait: number): Promise<boolean> {
  const [track] = stream.getVideoTracks()
  if (!track) return false
  let stop = (): void => undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const came = await new Promise<boolean>((done) => {
    timer = setTimeout(() => done(false), wait)
    stop = read(track, (picture) => {
      picture.close()
      done(true)
    })
  })
  clearTimeout(timer)
  stop()
  return came
}
