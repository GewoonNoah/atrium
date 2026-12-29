import { useEffect, useState } from 'react'
import { Logo } from '@/components/Logo'
import { Toast, Toasts } from '@/components/Toast'
import { useUpdate } from '@/hooks/useUpdate'
import { REPO_URL } from '@/lib/app'
import { formatBuild } from '@/lib/time'
import { noticeVersion, releaseUrl } from '@/lib/update'
import { isWebVersion } from '@/lib/web'
import { reloadPage, useWebUpdate } from '@/lib/webUpdate'
import { useStore } from '@/store'
import { isInstalled } from '@/web/installed'
import { newAddress, startMove, takeArrival } from '@/web/move'
import { pushOn } from '@/web/push'

/** A small card when a new version waits. It never takes focus and can be put away. */
export const UpdateNotice = isWebVersion ? WebUpdateNotice : AppUpdateNotice

function AppUpdateNotice() {
  const state = useUpdate()
  const version = noticeVersion(state)
  const ready = state?.status === 'ready'
  return (
    <Notice
      id={version}
      title={ready ? 'A new version is ready' : 'There is a new version of Atrium'}
      detail={`Version ${version}`}
      news={releaseUrl(version ?? '')}
      action={ready ? 'Restart to update' : 'Download'}
      run={() =>
        void (ready ? window.atrium?.installUpdate() : window.atrium?.openUpdateDownload())?.catch(
          () => undefined,
        )
      }
    />
  )
}

/** The same for the browser version, which only has to start again. */
function WebUpdateNotice() {
  const next = useWebUpdate((s) => (s.quiet ? null : s.next))
  const [busy, setBusy] = useState(false)
  if (!next) return <AddressNotice />
  return (
    <Notice
      id={next.id}
      title="There is a new version of Atrium"
      detail={`Version of ${formatBuild(next.at)}`}
      news={`${REPO_URL}/releases`}
      action="Update now"
      busy={busy}
      run={() => {
        setBusy(true)
        void reloadPage()
      }}
    />
  )
}

/** What to say about the address of this page: that there is a new one, or what is left to do there. */
type About = { to: string } | { push: Parameters<typeof pushOn>[0] }

/** Moves the browser to the new address of the page, with everything in it (web/move.ts). */
function AddressNotice() {
  const [about, setAbout] = useState<About | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    const arrival = takeArrival()
    if (arrival) {
      if (arrival.push) setAbout({ push: arrival.push })
      useStore.getState().showToast('Atrium moved. The old address now brings you here.')
      return
    }
    // An icon on the home screen always opens its own address.
    if (isInstalled()) return
    void newAddress().then(
      (to) => to && setAbout({ to }),
      () => undefined, // the next visit asks again
    )
  }, [])
  const run = async (): Promise<void> => {
    if (!about) return
    setBusy(true)
    setProblem(null)
    try {
      if ('to' in about) return await startMove() // the page leaves
      await pushOn(about.push)
      setAbout(null)
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e))
    }
    setBusy(false)
  }
  const moving = about && 'to' in about
  return (
    <Notice
      id={about && (moving ? about.to : 'push')}
      title={moving ? 'Atrium has a new address' : 'Turn your notifications on again'}
      detail={
        problem ??
        (moving
          ? `${new URL(about.to).host}. You stay signed in, and your settings and drafts go along.`
          : 'Your browser asks for this once on the new address.')
      }
      action={moving ? 'Move now' : 'Turn on'}
      busy={busy}
      run={() => void run()}
    />
  )
}

interface NoticeProps {
  /** The version it is about; null when there is none. */
  id: string | null
  title: string
  detail: string | null
  /** The page with what changed. */
  news?: string
  action: string
  busy?: boolean
  run: () => void
}

function Notice({ id, title, detail, news, action, busy = false, run }: NoticeProps) {
  const [dismissed, setDismissed] = useState<string | null>(null)
  return (
    <Toasts look="card">
      {id !== null && id !== dismissed && (
        <Toast
          look="card"
          picture={<Logo size={36} />}
          title={title}
          text={detail}
          link={news ? { label: 'What’s new', href: news } : undefined}
          action={{ label: action, run }}
          busy={busy}
          onClose={() => setDismissed(id)}
        />
      )}
    </Toasts>
  )
}
