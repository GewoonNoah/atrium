import { clamp } from '../thread-parts/format'

export const MIN_ZOOM = 1
export const MAX_ZOOM = 8

export interface View {
  scale: number
  x: number
  y: number
}
export const FIT: View = { scale: 1, x: 0, y: 0 }

export interface Box {
  width: number
  height: number
}

/** Keeps the picture from being dragged out of sight: an edge never comes past the middle gap. */
export function hold(view: View, picture: Box, stage: Box): View {
  if (view.scale <= MIN_ZOOM) return FIT
  const x = Math.max(0, (picture.width * view.scale - stage.width) / 2)
  const y = Math.max(0, (picture.height * view.scale - stage.height) / 2)
  return { scale: view.scale, x: clamp(view.x, -x, x), y: clamp(view.y, -y, y) }
}

/** Zooms towards a point, measured from the middle, so what is under the cursor stays there. */
export function zoomAt(view: View, next: number, point: { x: number; y: number }): View {
  const scale = clamp(next, MIN_ZOOM, MAX_ZOOM)
  if (scale === MIN_ZOOM) return FIT
  const ratio = scale / view.scale
  return {
    scale,
    x: point.x - (point.x - view.x) * ratio,
    y: point.y - (point.y - view.y) * ratio,
  }
}

/** The size at which a picture on its side fits; it was laid out for standing up. */
export function turnedScale(shown: Box, natural: Box, stage: Box): number {
  if (!shown.width || !shown.height) return 1
  return Math.min(
    natural.width / shown.width || 1,
    stage.width / shown.height,
    stage.height / shown.width,
  )
}
