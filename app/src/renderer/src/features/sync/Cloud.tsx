import { CircleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SyncCloud } from '@/api/types'
import { Modal } from '../dialogs/kit'
import { Group, Row } from '../settings-parts/kit'
import { useSubmit } from './authKit'
import { syncError } from './forms'

const LOOK_AGAIN = 4000

/** What somebody has to know before their chats are kept in the cloud. */
export function CloudTerms() {
  return (
    <ul className="cloud-terms">
      <li>
        Your chats work in the browser and on all your computers, also when they are all off. A new
        computer shows them as soon as you sign in.
      </li>
      <li>
        You connect your networks in the cloud, or move them there from the app on your computer. A
        network can see it as a new device.
      </li>
      <li>
        <b>
          Your messages and network sign-ins are kept on that server and are not end-to-end
          encrypted there.
        </b>{' '}
        Whoever runs it can read them, and what your account syncs, including mail passwords if you
        sync those.
      </li>
      <li>
        You can turn it off at any time. Everything in the cloud is then removed. Backups of the
        server can keep it for some days longer.
      </li>
    </ul>
  )
}

/**
 * Turns Atrium in the cloud on and off, in the app and in the browser. Not shown when the sync
 * server does not offer it.
 */
export function CloudSettings({
  load,
  change,
}: {
  load: () => Promise<SyncCloud>
  change: (on: boolean) => Promise<SyncCloud>
}) {
  const [cloud, setCloud] = useState<SyncCloud | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [asking, setAsking] = useState<'on' | 'off' | null>(null)
  const loader = useRef(load)
  const deleting = cloud?.state === 'deleting'
  useEffect(() => {
    let alive = true
    const look = (): void => {
      loader.current().then(
        (c) => {
          if (!alive) return
          setCloud(c)
          setProblem(null)
        },
        (e: unknown) => alive && setProblem(syncError(e)),
      )
    }
    look()
    const t = deleting ? setInterval(look, LOOK_AGAIN) : undefined
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [deleting])
  // Without an answer there is nothing to say, unless it was there a moment ago.
  if (!cloud?.available) return null
  const hint = {
    on: 'Your chats work while your computers are off. Move your accounts there below, or connect them there: choose it under “Which chats this app shows”, or open Atrium in the browser.',
    off: cloud.full
      ? 'It is full right now. Try again later.'
      : 'Keep your chats working when your computers are off. Your networks are then connected on a server.',
    stopped:
      'It was signed out, or the key of your account was replaced. Turn it on again to go on with the same chats. Otherwise they are removed 30 days after it stopped.',
    deleting: 'Signing out of the networks and removing the chats. This can take a few minutes.',
  }[cloud.state]
  return (
    <Group title="In the cloud">
      <Row id="cloud" title="Atrium in the cloud" hint={hint}>
        {(cloud.state === 'off' || cloud.state === 'stopped') && (
          <button
            className="btn primary"
            type="button"
            disabled={cloud.full}
            onClick={() => setAsking('on')}
          >
            {cloud.state === 'stopped' ? 'Turn on again…' : 'Turn on…'}
          </button>
        )}
        {(cloud.state === 'on' || cloud.state === 'stopped') && (
          <button className="btn" type="button" onClick={() => setAsking('off')}>
            Turn off…
          </button>
        )}
      </Row>
      {problem && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {problem}
        </p>
      )}
      {asking && (
        <CloudDialog
          on={asking === 'on'}
          change={async (on) => setCloud(await change(on))}
          onClose={() => setAsking(null)}
        />
      )}
    </Group>
  )
}

function CloudDialog({
  on,
  change,
  onClose,
}: {
  on: boolean
  change: (on: boolean) => Promise<void>
  onClose: () => void
}) {
  const { busy, error, run } = useSubmit()
  return (
    <Modal
      label="Atrium in the cloud"
      title={on ? 'Turn on Atrium in the cloud?' : 'Turn off Atrium in the cloud?'}
      sub={
        on
          ? undefined
          : 'It signs out of the networks that are connected there and removes those chats from the server, for all your computers and browsers. What is on the networks themselves and on this computer stays.'
      }
      onClose={onClose}
      onSubmit={() =>
        void run(async () => {
          await change(on)
          onClose()
        })
      }
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className={on ? 'btn primary' : 'btn danger'} type="submit" disabled={busy}>
            {on ? 'Turn on' : 'Turn off and remove'}
          </button>
        </>
      }
    >
      {on && <CloudTerms />}
    </Modal>
  )
}
