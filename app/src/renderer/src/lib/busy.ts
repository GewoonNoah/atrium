import { useEffect } from 'react'
import { useCalls } from '@/calls'
import { useStore } from '@/store'
import { useHands } from './handsfree'
import { panesBusy } from './split'

/** Atrium starts again for an update when nobody touched it for this long. */
export const AWAY_MS = 5 * 60_000
const TELL_MS = 30_000

const kept = new Set<object>()

/** While `on`, Atrium does not start again by itself: something here would be lost. */
export function useKeepOpen(on: boolean): void {
  useEffect(() => {
    if (!on) return
    const own = {}
    kept.add(own)
    return () => void kept.delete(own)
  }, [on])
}

/** A video without sound that repeats is a GIF, which says nothing about somebody watching. */
const plays = (media: HTMLMediaElement): boolean => !media.paused && !media.ended && !media.muted

/** Whether a restart would break something off now, or lose something that is kept nowhere. */
export function busyNow(): boolean {
  const s = useStore.getState()
  const calls = useCalls.getState()
  return (
    kept.size > 0 ||
    panesBusy() ||
    !!calls.mine ||
    !!calls.starting ||
    Object.keys(calls.calls).length > 0 ||
    useHands.getState().on ||
    s.dialog !== null ||
    s.editing !== null ||
    s.login.busy ||
    s.login.step !== null ||
    Object.keys(s.held).length > 0 ||
    Object.values(s.messages).some((list) =>
      list.some((m) => m.status === 'pending' && m.id.startsWith('pending:')),
    ) ||
    s.mail.drafts.some((d) => d.state !== 'writing' || d.files.length > 0) ||
    [...document.querySelectorAll<HTMLMediaElement>('audio, video')].some(plays)
  )
}

/** Keeps the desktop app up to date about it. */
export function tellBusy(): (() => void) | undefined {
  const tell = window.atrium?.setBusy
  if (!tell) return undefined
  const say = (): void => tell(busyNow())
  say()
  const timer = setInterval(say, TELL_MS)
  return () => clearInterval(timer)
}
