import { useEffect } from 'react'
import type { MailWebBox } from '@shared/ipc'
import { getClient } from '@/api/session'
import { flushMailDrafts } from '@/lib/mailDrafts'
import { loadMailFiles } from '@/lib/mailFiles'
import { useStore } from '@/store'
import { openMailto } from './compose'
import { mailArrived } from './ready'

/** Keeps the web mailboxes in the desktop shell in step. Only in the main window. */
export function MailBridge(): null {
  const loaded = useStore((s) => s.mail.loaded)
  // As one text: a new unread count is no reason to tell the shell anything.
  const boxes = useStore((s) =>
    JSON.stringify(
      s.mail.boxes
        .filter((b) => b.kind === 'web')
        .map<MailWebBox>((b, _, web) => ({
          id: b.id,
          name: b.name,
          provider: b.provider as MailWebBox['provider'],
          url: b.url ?? '',
          session: b.session_of || b.id,
          // A shared mailbox opens with the sign-in of another one.
          account: (web.find((other) => other.id === b.session_of) ?? b).email,
        })),
    ),
  )
  const settings = useStore((s) => s.mail.webSettings)

  // Never before the list is known: a mailbox that is missing loses its sign-in.
  useEffect(() => {
    if (!loaded) return
    window.atrium
      ?.mailWebSync?.(JSON.parse(boxes) as MailWebBox[], settings)
      .catch((error: unknown) => console.error('Could not set up the web mailboxes', error))
  }, [loaded, boxes, settings])

  useEffect(
    () => window.atrium?.onMailWebState?.((state) => useStore.getState().mailWebState(state)),
    [],
  )

  useEffect(
    () =>
      window.atrium?.onMailWebRecent?.(({ id, ...recent }) => {
        // An older core has no place for it, and then the page is the only place to see it.
        getClient()
          .mail.putRecent(id, recent)
          .catch(() => undefined)
      }),
    [],
  )

  useEffect(
    () =>
      useStore.subscribe((s, old) => {
        if (s.mail.arrived !== old.mail.arrived) void mailArrived(s.mail.arrived)
      }),
    [],
  )

  useEffect(() => {
    let waiting: string[] = []
    const open = (url: string): void => {
      // At the start of Atrium the mailboxes come a moment later.
      if (useStore.getState().mail.loaded) openMailto(url)
      else waiting.push(url)
    }
    const stopLoading = useStore.subscribe((s, before) => {
      if (!s.mail.loaded || before.mail.loaded) return
      const urls = waiting
      waiting = []
      urls.forEach(openMailto)
    })
    const stop = window.atrium?.onMailto?.(open)
    return () => {
      stopLoading()
      stop?.()
    }
  }, [])

  useEffect(() => {
    const { drafts } = useStore.getState().mail
    void loadMailFiles(drafts.map((d) => d.id)).then((found) => {
      if (found.size === 0) return
      useStore.setState((s) => ({
        mail: {
          ...s.mail,
          drafts: s.mail.drafts.map((d) =>
            found.has(d.id) && d.files.length === 0 ? { ...d, files: found.get(d.id) ?? [] } : d,
          ),
        },
      }))
    })
    window.addEventListener('beforeunload', flushMailDrafts)
    return () => window.removeEventListener('beforeunload', flushMailDrafts)
  }, [])
  return null
}
