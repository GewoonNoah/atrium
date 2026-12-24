import { useStore } from '@/store'
import { visibleConversations } from '@/store/selectors'

/**
 * Every chat that opens has to come from the computer, over the line of a phone. So the messages of
 * the chats at the top of the list are fetched before somebody opens one. They are only in the
 * memory of the page, and nobody is told that they were read.
 */

/** About two screens of a phone. */
const CHATS = 20
/** Few, so that what a person asks for meanwhile does not wait behind them. */
const AT_ONCE = 3
/** Many changes of the list become one look at it. */
const WAIT = 500

export function followAhead(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let busy = false
  let stopped = false

  const next = (): string | undefined => {
    const s = useStore.getState()
    if (stopped || !s.loaded || s.copied || !s.streamOpen) return undefined
    if (document.visibilityState !== 'visible') return undefined
    return visibleConversations(s, Date.now())
      .slice(0, CHATS)
      .find((c) => !s.timelines[c.key])?.key
  }
  const work = async (): Promise<void> => {
    for (let key = next(); key; key = next()) await useStore.getState().loadTimeline(key)
  }
  const look = async (): Promise<void> => {
    timer = undefined
    if (busy) return plan()
    busy = true
    try {
      await Promise.all(Array.from({ length: AT_ONCE }, work))
    } finally {
      busy = false
    }
  }
  const plan = (): void => {
    if (!stopped) timer ??= setTimeout(() => void look(), WAIT)
  }

  const unsubscribe = useStore.subscribe((s, before) => {
    if (
      s.chats !== before.chats ||
      s.copied !== before.copied ||
      s.streamOpen !== before.streamOpen ||
      s.loaded !== before.loaded
    )
      plan()
  })
  document.addEventListener('visibilitychange', plan)
  plan()
  return () => {
    stopped = true
    clearTimeout(timer)
    unsubscribe()
    document.removeEventListener('visibilitychange', plan)
  }
}
