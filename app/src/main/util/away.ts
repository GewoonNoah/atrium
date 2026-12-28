import { watchWaylandIdle, waylandSocket } from './waylandIdle'

/** Atrium may restart for an update when nobody touched the computer for this long. */
export const AWAY_MS = 5 * 60 * 1000

/**
 * Whether nobody uses the computer, in any app. Null on a desktop that does not say so (see
 * watchComputer): then nobody knows.
 */
export function watchAway(
  idleSeconds: () => number,
  env: Record<string, string | undefined>,
  watch = watchWaylandIdle,
): () => boolean | null {
  const socket = waylandSocket(env)
  let desktop: boolean | null = null
  if (socket) watch(socket, AWAY_MS, (idle) => (desktop = idle))
  let tells = false
  return () => {
    if (desktop !== null) return desktop
    const idle = idleSeconds()
    // Under Wayland this may only be about the windows of old apps.
    tells ||= idle > 0 && !socket
    return tells ? idle * 1000 >= AWAY_MS : null
  }
}
