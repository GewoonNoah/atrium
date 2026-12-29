import { getClient } from '@/api/session'
import { useStore } from '@/store'

type State = ReturnType<typeof useStore.getState>

const PATIENCE_MS = 60_000

/** The chats and mailboxes come in after the page: this waits until what is wanted is there. */
export function whenThere(
  there: (s: State) => boolean,
  open: () => void,
  tooLate?: () => void,
): () => void {
  if (there(useStore.getState())) {
    open()
    return () => undefined
  }
  const end = (): void => {
    stop()
    clearTimeout(timer)
  }
  const stop = useStore.subscribe((s) => {
    if (!there(s)) return
    end()
    open()
  })
  const timer = setTimeout(() => {
    end()
    tooLate?.()
  }, PATIENCE_MS)
  return end
}

/** Stops waiting for the chat of the notification before this one. */
let forget: () => void = () => undefined

/**
 * Opens the chat of a notification that was pressed. The window does not have every chat: not at its
 * start, not one that came while a phone had it asleep, and not every archived one.
 */
export function openNotifiedChat(id: string): void {
  forget()
  const before = useStore.getState().activeKey
  const open = (): void => {
    const s = useStore.getState()
    // Somebody who opened another chat in the meantime stays there.
    if (s.activeKey === before) s.openChat(id)
  }
  const failed = (): void =>
    useStore.getState().showToast('Could not open this chat', { tone: 'error' })
  const stopChat = whenThere((s) => !!s.chats[id], open, failed)
  // The list of last time does not count: Atrium cannot be asked for a chat yet.
  const stopAsking = whenThere(
    (s) => !!s.chats[id] || (s.loaded && !s.copied),
    () => {
      if (useStore.getState().chats[id]) return
      // When this fails the chat can still come in with the others.
      getClient()
        .chat(id)
        .then((chat) => useStore.getState().adoptChats([chat]))
        .catch(() => undefined)
    },
  )
  forget = () => {
    stopChat()
    stopAsking()
  }
}
