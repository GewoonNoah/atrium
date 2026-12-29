/** Set in a browser that gets notifications while Atrium is closed (web/push.ts). */
let tell: ((ids: string[]) => void) | undefined

export const onShown = (fn: typeof tell): void => void (tell = fn)

/** Set there too: whether a push message comes before an event, so that the page does not say it as well. */
let pushes: (() => Promise<boolean>) | undefined

export const onAskEventPush = (fn: typeof pushes): void => void (pushes = fn)

export const eventsArePushed = async (): Promise<boolean> =>
  (await pushes?.().catch(() => false)) ?? false

/** Somebody was busy in Atrium when these messages, mails, calls or events came in: no push has to follow. */
export function wasShown(ids: string[]): void {
  if (ids.length > 0) tell?.(ids)
}
