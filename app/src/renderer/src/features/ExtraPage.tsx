import { useEffect } from 'react'
import { useCalls } from '@/calls'
import { busyNow } from '@/lib/busy'
import { flushMailDrafts } from '@/lib/mailDrafts'
import { whenThere } from '@/lib/openNotified'
import { isPane, placeQuery, startPlace } from '@/lib/page'
import { flushDrafts } from '@/lib/prefs'
import {
  hasUnsent,
  paneId,
  placeNow,
  splitHost,
  UNSENT,
  type Forwarded,
  type PaneApi,
} from '@/lib/split'
import { useStore } from '@/store'
import { usePlaceTitle } from './placeTitle'

type State = ReturnType<typeof useStore.getState>

/** How often a pane tells that somebody uses it. The passcode comes after minutes. */
const USED_MS = 5_000

const inCall = (): boolean => {
  const { mine, starting } = useCalls.getState()
  return !!mine || !!starting
}

const sending = (s: State): boolean =>
  Object.keys(s.held).length > 0 ||
  Object.values(s.messages).some((list) =>
    list.some((m) => m.status === 'pending' && m.id.startsWith('pending:')),
  )

/** What has to be there before this can be done; null when it can be done at once. */
function needs(name: Forwarded, args: unknown[]): ((s: State) => boolean) | null {
  switch (name) {
    case 'openConversation':
    case 'openChat':
    case 'openMessage':
    case 'openReminder':
    case 'openCommunity':
    case 'dropFiles':
      return (s) => s.loaded && !s.copied
    case 'startMail':
    case 'openMailLink':
    case 'openMessageMail':
      return (s) => s.mail.loaded
    // The draft can come from the page of the window.
    case 'resumeMail':
      return (s) => s.mail.drafts.some((d) => d.id === args[0])
    default:
      return null
  }
}

const api: PaneApi = {
  run(name, args, first) {
    if (first?.chats) useStore.getState().adoptChats(Object.values(first.chats))
    let answer: unknown
    const act = (): void => {
      const run = useStore.getState()[name] as (...args: unknown[]) => unknown
      answer = run(...args)
    }
    const there = needs(name, args)
    if (there) whenThere(there, act, act)
    else act()
    return answer
  },
  focus: () => window.focus(),
  stays() {
    if (inCall()) return 'End the call first.'
    if (hasUnsent()) return UNSENT
    return useStore.getState().mail.drafts.some((d) => d.state !== 'writing')
      ? 'A mail is still being sent. Try again in a moment.'
      : null
  },
  flush() {
    useStore.getState().flushHeld()
    flushDrafts()
    flushMailDrafts()
  },
  sending: () => sending(useStore.getState()),
  busy: busyNow,
  calling: () => useCalls.getState().mine !== null,
}

/** Links an extra page (lib/page.ts) with what is around it: the window it is in, or its address. */
export function ExtraPage(): null {
  const title = usePlaceTitle()
  // As text, so it only changes when the place does.
  const place = useStore((s) => JSON.stringify(placeNow(s)))

  // The chat it starts with opens with the chats (store/connection.ts); this is for the mail.
  useEffect(() => {
    if (startPlace?.view !== 'mail') return
    const { key } = startPlace
    return whenThere(
      (s) => s.mail.loaded,
      () => {
        const s = useStore.getState()
        if (s.view !== 'mail') return
        s.openMail()
        if (key) s.openMessageMail(key)
      },
    )
  }, [])

  useEffect(() => {
    const now = JSON.parse(place) as ReturnType<typeof placeNow>
    if (isPane) splitHost()?.tell(paneId(), now, title)
    // Loading the window again, or opening it again at the next start, then shows the same.
    else history.replaceState(history.state, '', `?${placeQuery(paneId(), now)}`)
  }, [place, title])

  useEffect(() => {
    if (!isPane) return
    const id = paneId()
    splitHost()?.join(id, api)
    const focused = (): void => splitHost()?.focused(id)
    let last = 0
    const used = (): void => {
      if (Date.now() - last < USED_MS) return
      last = Date.now()
      splitHost()?.used()
    }
    window.addEventListener('focus', focused)
    window.addEventListener('pointerdown', focused, true)
    for (const type of ['pointermove', 'keydown', 'wheel'])
      window.addEventListener(type, used, { capture: true, passive: true })
    return () => {
      window.removeEventListener('focus', focused)
      window.removeEventListener('pointerdown', focused, true)
      for (const type of ['pointermove', 'keydown', 'wheel'])
        window.removeEventListener(type, used, true)
    }
  }, [])
  return null
}
