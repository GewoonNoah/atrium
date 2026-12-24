import type { Attachment } from '@/api/types'
import { isVisual } from '../viewer/kind'

/** From this size the core waits for a click, see core/internal/bridges/later.go. */
export const LARGE = 25_000_000

/**
 * An old photo or voice message that comes in once someone looks at it, and one the phone must be
 * asked for: what that is only turns out then. A large one waits for a click.
 */
export const comesWhenSeen = (a: Attachment): boolean =>
  a.state === 'on_demand' &&
  (isVisual(a) ||
    a.kind === 'sticker' ||
    a.kind === 'audio' ||
    !!a.retry_ref?.startsWith('ask-')) &&
  !(a.size && a.size > LARGE)

/** Why a file is not here, in words. Empty when the button says enough. */
export function whyNotHere(a: Attachment): string {
  switch (a.state) {
    case 'too_large':
      return 'Not downloaded: the file is larger than Atrium keeps.'
    case 'low_disk':
      return 'Not downloaded: the disk is almost full. Free some space and try again.'
    case 'failed':
      return a.why === 'phone_silent'
        ? 'Your phone did not send this file. Check that it is online and try again.'
        : 'This file could not be fetched'
    case 'gone':
      return 'This file is no longer available.'
    case 'queued':
      return 'Downloading…'
    default:
      return ''
  }
}
