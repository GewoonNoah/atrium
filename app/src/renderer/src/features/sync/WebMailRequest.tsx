import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { busyHere } from '@/lib/front'
import { td } from '@/lib/i18n'
import { clearNotification, notify } from '@/lib/notify'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { Modal, useAction } from '../dialogs/kit'
import { useApprovals } from './approvals'
import { syncError } from './forms'
import { refreshSyncStatus, useSyncStatus } from './syncState'

const TAG = 'web-mail'

/** A browser asks for the mail of this computer. A browser itself can never say yes. */
export function WebMailRequest() {
  const status = useSyncStatus()
  const id = (!isWebVersion && !status?.web_mail && status?.web_mail_ask) || 0
  const [later, setLater] = useState(0)
  const busy = useStore(
    (s) => s.dialog !== null || s.login.network !== null || s.agentLogin !== null,
  )
  const signingIn = useApprovals((s) => s.list.some((a) => !s.later.includes(a.id)))

  useEffect(() => {
    if (!id || busyHere()) return
    notify({
      title: 'A browser asks for your mail',
      body: 'Was that you? Open Atrium to allow it.',
      chatId: '',
      tag: TAG,
    })
    return () => clearNotification(TAG)
  }, [id])

  if (!id || id === later || busy || signingIn) return null
  return <Request key={id} onClose={() => setLater(id)} />
}

function Request({ onClose }: { onClose: () => void }) {
  const { busy, error, run } = useAction()
  const answer = (yes: boolean): void =>
    void run(async () => {
      try {
        await getClient().syncOptions(yes ? { web_mail: true } : { web_mail_deny: true })
      } catch (e) {
        throw new Error(td(syncError(e)), { cause: e })
      }
      await refreshSyncStatus()
      if (yes) useStore.getState().showToast('Mail in the browser is on', { tone: 'done' })
    })
  // It can come up while somebody types, so Enter does not say yes.
  return (
    <Modal
      label="Mail in the browser"
      title="Allow mail in the browser?"
      sub="A browser that is signed in to your account asks for it. Allow it only if you asked for this yourself just now."
      width={420}
      onClose={onClose}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" disabled={busy} onClick={() => answer(false)}>
            Deny
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={busy}
            onClick={() => answer(true)}
          >
            Allow
          </button>
        </>
      }
    >
      <p>
        Every browser that is signed in to this account can then read and send the mail of this
        computer. Whoever gets into such a browser can too, with the codes and links that reset
        passwords. You turn it off in Settings, Cloud and browser.
      </p>
    </Modal>
  )
}
