import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { leads } from '@/lib/page'
import { whileHere } from '@/lib/viewing'
import { useStore } from '@/store'

/** The name of this window or tab: another one can be open on the same chats, and stay in use. */
const SCREEN = Math.random().toString(36).slice(2)

/** In a browser nobody can say more than whether this page is in front. */
const atComputer = async (): Promise<boolean> =>
  (await window.atrium?.atComputer()) ?? document.hasFocus()

/**
 * Tells the core that somebody uses this computer, for a person who chose to stay online for that:
 * WhatsApp and Messenger then say who is typing in every chat, not only while one is open.
 */
export function useHere(): void {
  const ready = useStore((s) => s.coreStatus === 'ready' && leads(s))
  const epoch = useStore((s) => s.epoch)
  const version = useStore((s) => s.typedVersions[''] ?? 0)
  const [wanted, setWanted] = useState(false)
  useEffect(() => {
    if (!ready) return
    let live = true
    getClient()
      .typedSettings()
      .then((s) => live && setWanted(s.on && s.stay_online))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [ready, epoch, version])
  useEffect(() => {
    if (!ready || !wanted) return
    return whileHere(atComputer, (here) => {
      void getClient()
        .here(here, SCREEN)
        .catch(() => undefined)
    })
  }, [ready, wanted, epoch])
}
