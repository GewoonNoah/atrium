import { useEffect } from 'react'
import type { MailWebBox, MailWebState } from '@shared/ipc'
import { getClient } from '@/api/session'
import {
  flushMailDrafts,
  leaveMailDrafts,
  MAIL_DRAFTS,
  takeMailDrafts,
  type MailDraft,
} from '@/lib/mailDrafts'
import { loadMailFiles, loadMailPages } from '@/lib/mailFiles'
import { followMailLinks } from '@/lib/mailLinks'
import { isExtra, leads } from '@/lib/page'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { openMailto } from './compose'
import { mailArrived } from './ready'

/** Coming back to Atrium looks for new mail, but not again within this time. */
const BACK_MS = 60_000

/** The mail of this page: what is being written, and how the web mailboxes are. */
export function MailBridge() {
  const main = useStore(leads)

  useEffect(() => {
    const said = (state: MailWebState): void => useStore.getState().mailWebState(state)
    const stop = window.atrium?.onMailWebState?.(said)
    // The main page hears them all when it tells which mailboxes there are.
    if (isExtra)
      window.atrium
        ?.mailWebStates?.()
        .then((states) => states.forEach(said))
        .catch(() => undefined)
    return stop
  }, [])

  useEffect(() => {
    void loadParts(leads(useStore.getState()))
    let soon: ReturnType<typeof setTimeout> | undefined
    // Another page of Atrium changed a draft. Its files and formatting are written a moment later.
    const take = (event: StorageEvent): void => {
      if (event.key !== MAIL_DRAFTS) return
      const { drafts, composing } = useStore.getState().mail
      const next = takeMailDrafts(drafts, composing)
      if (!next) return
      useStore.setState((s) => ({
        mail: {
          ...s.mail,
          drafts: next,
          composing: next.some((d) => d.id === composing) ? composing : null,
        },
      }))
      clearTimeout(soon)
      soon = setTimeout(() => void loadParts(false), PARTS_MS)
    }
    // The main page starts again with all of them; any other one leaves them to the others.
    const leave = (): void =>
      isExtra ? leaveMailDrafts(useStore.getState().mail.drafts) : flushMailDrafts()
    window.addEventListener('storage', take)
    window.addEventListener('beforeunload', flushMailDrafts)
    window.addEventListener('pagehide', leave)
    return () => {
      clearTimeout(soon)
      window.removeEventListener('storage', take)
      window.removeEventListener('beforeunload', flushMailDrafts)
      window.removeEventListener('pagehide', leave)
    }
  }, [])

  return main ? <MainMail /> : null
}

/** What may happen only once: jobs in the web mailboxes, looking for new mail and mailto: links. */
function MainMail(): null {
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
      window.atrium?.onMailWebPhotos?.(({ id, photos }) => {
        // They come again when the page shows these people the next time.
        getClient()
          .mail.putPhotos(id, photos)
          .catch(() => undefined)
      }),
    [],
  )

  useEffect(() => {
    let last = Date.now()
    const look = (): void => {
      last = Date.now()
      const { boxes, webSettings } = useStore.getState().mail
      if (boxes.some((b) => b.kind === 'imap'))
        getClient()
          .mail.refresh({ role: 'inbox' })
          .catch(() => undefined)
      // Who chose "Never" wants no pages that open by themselves.
      if (webSettings.checkMinutes > 0 && boxes.some((b) => b.kind === 'web'))
        window.atrium?.mailWebCheck?.()
    }
    const back = (): void => {
      if (Date.now() - last >= BACK_MS) look()
    }
    window.addEventListener('focus', back)
    window.addEventListener('online', look)
    return () => {
      window.removeEventListener('focus', back)
      window.removeEventListener('online', look)
    }
  }, [])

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
      if (useStore.getState().mail.loaded) return openMailto(url)
      waiting.push(url)
      // In a browser mail can be off or away. Its page says so, and this mail opens when it is there.
      if (isWebVersion) useStore.getState().openMail()
    }
    const stopLoading = useStore.subscribe((s, before) => {
      if (!s.mail.loaded || before.mail.loaded) return
      const urls = waiting
      waiting = []
      urls.forEach(openMailto)
    })
    const stop = window.atrium?.onMailto?.(open) ?? followMailLinks(open)
    return () => {
      stopLoading()
      stop()
    }
  }, [])
  return null
}

const PARTS_MS = 1_000

/** The files and the formatting of the drafts, which are kept apart from the text. */
async function loadParts(tidy: boolean): Promise<void> {
  const { drafts } = useStore.getState().mail
  const ids = drafts.map((d) => d.id)
  const change = (one: (d: MailDraft) => MailDraft): void =>
    useStore.setState((s) => ({ mail: { ...s.mail, drafts: s.mail.drafts.map(one) } }))
  await Promise.all([
    loadMailFiles(ids, tidy).then((found) => {
      if (found.size === 0) return
      change((d) =>
        found.has(d.id) && d.files.length === 0 ? { ...d, files: found.get(d.id) ?? [] } : d,
      )
    }),
    loadMailPages(ids, tidy).then((found) => {
      if (!drafts.some((d) => d.rich)) return
      // Without its page a draft goes on with its text.
      change((d) =>
        d.rich && d.html === undefined ? { ...d, html: found.get(d.id), rich: false } : d,
      )
    }),
  ])
}
