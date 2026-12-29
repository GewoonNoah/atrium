/** Set in a browser that gets notifications while Atrium is closed (web/push.ts). */
let tell: ((ids: string[]) => void) | undefined

export const onShown = (fn: typeof tell): void => void (tell = fn)

/** Somebody was busy in Atrium when these messages, mails or calls came in: no push has to follow. */
export function wasShown(ids: string[]): void {
  if (ids.length > 0) tell?.(ids)
}
