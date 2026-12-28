import { CircleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SyncCloud } from '@/api/types'
import { Modal } from '../dialogs/kit'
import { Group, Row } from '../settings-parts/kit'
import { useSubmit } from './authKit'
import { syncError } from './forms'

const LOOK_AGAIN = 4000
/** Moving accounts and choosing which chats to show are only in the app. */
const IN_BROWSER = import.meta.env.VITE_ATRIUM_WEB === true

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
        Your calendars can be there too: move them under Accounts, or connect them there. Mail stays
        on your computers.
      </li>
      <li>
        <b>What is stored there is encrypted, and only your devices can open it.</b> Whoever gets
        hold of the disk or a backup cannot read it.
      </li>
      <li>
        While it runs, the server has the key in its memory, because it needs that to talk to your
        networks and calendars. Whoever takes over the running server could read along, and could
        also read what your account syncs.
      </li>
      <li>
        After the server starts again, no messages come in until Atrium is open on one of your
        devices. That gives the key back by itself.
      </li>
      <li>
        You decide. You can lock it, or turn it off and remove everything, at any time. Backups of
        the server can keep the encrypted copy for some days longer.
      </li>
    </ul>
  )
}

/**
 * Turns Atrium in the cloud on and off, and locks it, in the app and in the browser. Not shown when the sync
 * server does not offer it.
 */
export function CloudSettings({
  load,
  change,
  lock,
}: {
  load: () => Promise<SyncCloud>
  change: (on: boolean) => Promise<SyncCloud>
  lock: (locked: boolean) => Promise<SyncCloud>
}) {
  const [cloud, setCloud] = useState<SyncCloud | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [asking, setAsking] = useState<Question | null>(null)
  const unlocking = useSubmit()
  const loader = useRef(load)
  // Both change without this window.
  const waiting = cloud?.state === 'deleting' || (cloud?.state === 'locked' && !cloud.paused)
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
    const t = waiting ? setInterval(look, LOOK_AGAIN) : undefined
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [waiting])
  // Without an answer there is nothing to say, unless it was there a moment ago.
  if (!cloud?.available) return null
  const hint = {
    on: IN_BROWSER
      ? 'Your chats work while your computers are off. Connect your networks under Accounts while this browser shows the cloud, or move your accounts there from the app on your computer.'
      : 'Your chats work while your computers are off. Move your accounts there below, or connect them there: choose it under “Which chats this app shows”, or open Atrium in the browser.',
    locked: cloud.paused
      ? 'You locked it. Your chats are still there, encrypted. No messages come in until you unlock it.'
      : 'The server started again and waits for the key. An open Atrium gives it by itself within a few minutes.',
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
        {cloud.state === 'locked' && (
          <button
            className="btn primary"
            type="button"
            disabled={unlocking.busy}
            onClick={() => void unlocking.run(async () => setCloud(await lock(false)))}
          >
            {unlocking.busy ? 'Unlocking…' : 'Unlock'}
          </button>
        )}
      </Row>
      {cloud.state === 'on' && (
        <Row id="cloud-lock" title="Lock it for a while" hint={QUESTIONS.lock.sub}>
          <button className="btn" type="button" onClick={() => setAsking('lock')}>
            Lock…
          </button>
        </Row>
      )}
      {(cloud.state === 'on' || cloud.state === 'locked' || cloud.state === 'stopped') && (
        <Row id="cloud-off" title="Turn it off" hint={QUESTIONS.off.sub}>
          <button className="btn" type="button" onClick={() => setAsking('off')}>
            Turn off…
          </button>
        </Row>
      )}
      {(problem ?? unlocking.error) && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {problem ?? unlocking.error}
        </p>
      )}
      {asking && (
        <CloudDialog
          question={asking}
          yes={async () =>
            setCloud(await (asking === 'lock' ? lock(true) : change(asking === 'on')))
          }
          onClose={() => setAsking(null)}
        />
      )}
    </Group>
  )
}

type Question = 'on' | 'off' | 'lock'

const QUESTIONS: Record<Question, { title: string; sub?: string; yes: string }> = {
  on: { title: 'Turn on Atrium in the cloud?', yes: 'Turn on' },
  off: {
    title: 'Turn off Atrium in the cloud?',
    sub: 'It signs out of the networks that are connected there and removes those chats and the calendars you connected there from the server, for all your computers and browsers. What is on the networks and in your calendars themselves and on this computer stays.',
    yes: 'Turn off and remove',
  },
  lock: {
    title: 'Lock Atrium in the cloud?',
    sub: 'Pauses it and removes nothing. The server forgets the key to your chats, so nobody can read them there. Until you unlock it, your own devices cannot show them either, no messages come in and nothing you planned is sent.',
    yes: 'Lock',
  },
}

function CloudDialog({
  question,
  yes,
  onClose,
}: {
  question: Question
  yes: () => Promise<void>
  onClose: () => void
}) {
  const { busy, error, run } = useSubmit()
  const q = QUESTIONS[question]
  return (
    <Modal
      label="Atrium in the cloud"
      title={q.title}
      sub={q.sub}
      onClose={onClose}
      onSubmit={() =>
        void run(async () => {
          await yes()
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
          <button
            className={question === 'off' ? 'btn danger' : 'btn primary'}
            type="submit"
            disabled={busy}
          >
            {q.yes}
          </button>
        </>
      }
    >
      {question === 'on' && <CloudTerms />}
    </Modal>
  )
}
