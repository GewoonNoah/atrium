/**
 * What this page of Atrium is. There is one main page. Beside it there can be extra pages: the whole
 * app again with `?beside=`, as a pane of a split screen (a frame in the window) or as a window of
 * its own. An extra page shows and changes everything, but leaves what may happen only once to the
 * main one: notifications, sounds, the badge, jobs and questions of agents. A window for one chat
 * (`?chat=`) does so too.
 */

import type { PagePlace } from '@shared/ipc'

const params = new URLSearchParams(typeof location === 'undefined' ? '' : location.search)

export const isExtra = params.has('beside')
/** In a frame of another page of Atrium, which has the title bar, the lock and the calls. */
export const isPane = isExtra && window.parent !== window

/** Whether this is the main page. */
export const leads = (s: { soloKey: string | null }): boolean => !s.soloKey && !isExtra

/** What an extra page opens with. The key is an open conversation, or an open message in mail. */
export type Place = PagePlace

/** Pages to open beside another one or again at the next start. Adding an account is not one. */
const PLACES = [
  'inbox',
  'mail',
  'calendar',
  'today',
  'files',
  'calls',
  'communities',
  'status',
  'stats',
  'ask',
  'settings',
] as const
export type PlaceView = (typeof PLACES)[number]

/** A place from the address, the storage or another window, which can hold anything. */
export function readPlace(value: unknown): Place & { view: PlaceView } {
  const { view, key } = (value ?? {}) as Partial<Place>
  const known = PLACES.find((p) => p === view) ?? 'inbox'
  const opens = known === 'inbox' || known === 'mail'
  return opens && typeof key === 'string' && key && key.length <= 500
    ? { view: known, key }
    : { view: known }
}

export const placeQuery = (id: string, place: Place): string => {
  const query = new URLSearchParams({ beside: id, page: place.view })
  if (place.key) query.set('open', place.key)
  return query.toString()
}

/** Where this extra page starts. */
export const startPlace = isExtra
  ? readPlace({ view: params.get('page'), key: params.get('open') ?? undefined })
  : null

/** Starts Atrium again. A pane is part of its window, so that starts again as a whole. */
export function startAgain(): void {
  ;(isPane ? window.parent.location : location).reload()
}
