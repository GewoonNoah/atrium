import { Laptop, Server } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { SyncCloud } from '@/api/types'
import { Popover } from '@/components/Popover'
import { Group, Row, Switch } from '@/features/settings-parts/kit'
import { CloudSettings } from '@/features/sync/Cloud'
import { Problem, useSubmit } from '@/features/sync/authKit'
import { BOTH_LABEL, useBoth } from '@/features/sync/both'
import { Passkeys } from '@/features/sync/Passkeys'
import { TwoStep } from '@/features/sync/TwoStep'
import { startAgain } from '@/lib/page'
import { useStore } from '@/store'
import {
  cloudStatus,
  computers,
  lockCloud,
  setCloud,
  twoStep,
  unlockCloud,
  type Computer,
} from './account'
import { keepsCopy, setKeepsCopy } from './copy'
import { addPasskey, canUsePasskeys, mayAddPasskey, passkeys, removePasskey } from './passkey'
import { signOutOfBrowser } from './runtime'
import {
  chooseComputer,
  chosenComputer,
  loadSession,
  staysSignedIn,
  switchComputer,
  type WebSession,
} from './session'

/** The settings page "Account and sync" in the browser. The account itself is managed on a computer. */
export default function WebAccount() {
  const [session] = useState(loadSession)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <Group title="Account">
        <Row
          id="sync"
          title={session?.name ?? 'Signed in'}
          hint="Passwords, recovery keys and signed-in devices are managed in the Atrium app on your computer."
        >
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void signOutOfBrowser()
            }}
          >
            Sign out
          </button>
        </Row>
      </Group>
      {session && <MyPasskeys session={session} />}
      {session && <TwoStep load={() => twoStep(session)} />}
    </>
  )
}

/**
 * Adding one is only possible shortly after signing in, so that somebody who finds this browser open
 * cannot leave one of their own behind. After that the button signs out, and the page asks again.
 */
function MyPasskeys({ session }: { session: WebSession }) {
  const [can, setCan] = useState<'add' | 'again' | null>(null)
  const [made, setMade] = useState(0)
  const { busy, error, run } = useSubmit()
  useEffect(() => {
    void canUsePasskeys().then(async (able) => {
      if (able) setCan((await mayAddPasskey(session).catch(() => false)) ? 'add' : 'again')
    })
  }, [session, made])
  const add = (): void =>
    void run(async () => {
      if (can === 'again') return signOutOfBrowser()
      try {
        await addPasskey(session)
      } finally {
        setMade((n) => n + 1) // also when it became too late in the meantime
      }
    })
  return (
    <>
      <Passkeys
        key={made}
        load={() => passkeys(session)}
        remove={(id) => removePasskey(session, id)}
        hint={
          can === 'again'
            ? 'You signed in here a while ago. Sign out and in again first, and the page asks whether you want a passkey. That way nobody who finds this browser open can add one.'
            : can === 'add'
              ? 'Next time you sign in with Face ID, a fingerprint or Windows Hello. Only make one on a device that is yours.'
              : 'This browser cannot make passkeys for Atrium.'
        }
        add={
          can && (
            <button className="btn" type="button" disabled={busy} onClick={add}>
              {can === 'again' ? 'Sign out' : busy ? 'Waiting for your device…' : 'Add a passkey'}
            </button>
          )
        }
      />
      {error && <Problem text={error} />}
    </>
  )
}

/** What this browser keeps for itself. */
function ThisBrowser() {
  const [copy, setCopy] = useState(keepsCopy)
  const [stays] = useState(staysSignedIn)
  return (
    <Group title="This browser">
      <Switch
        id="copy"
        title="Show the chat list right away"
        hint={
          stays
            ? 'Keeps a copy of your newest chats in this browser, encrypted: names and the last message of each. Whoever can use this browser could see it, also while your computer is off. Only for a phone or computer that is yours.'
            : 'Sign in with “Stay signed in” first. Without it nothing is kept here.'
        }
        checked={copy}
        disabled={!stays}
        onChange={(on) => {
          setKeepsCopy(on)
          setCopy(on)
        }}
      />
    </Group>
  )
}

/** The settings page "Cloud and browser" in the browser: where its chats come from, and what it keeps. */
export function WebCloud() {
  const [session] = useState(loadSession)
  const [list, setList] = useState<Computer[]>([])
  const current = chosenComputer()
  const both = useBoth()
  useEffect(() => {
    if (session) computers(session).then(setList, () => undefined)
  }, [session])
  /** For what ends the cloud. When its chats are the ones on the screen, the page starts again. */
  const without = async (end: () => Promise<SyncCloud>): Promise<SyncCloud> => {
    const was = session && (await cloudStatus(session))
    const now = await end()
    if (was?.device_id && was.device_id === current) {
      chooseComputer(null)
      startAgain()
    }
    return now
  }
  const mine = list.find((c) => c.id === current)
  const others = list.filter((c) => c.id !== current)
  return (
    <>
      <Group title="Computer">
        <Row
          title={mine?.name ?? 'Your computer'}
          hint={
            mine?.alwaysOn
              ? 'Your chats come from the Cloud. You can connect networks to it from here.'
              : 'Your chats come from this computer. It has to be on, with Atrium running.'
          }
        >
          {others.length > 0 && (
            <Popover
              label="Choose a computer"
              trigger={(p) => (
                <button className="btn" type="button" {...p}>
                  Use another computer
                </button>
              )}
            >
              {() =>
                others.map((c) => (
                  <button
                    key={c.id}
                    className="menu-item"
                    type="button"
                    onClick={() => {
                      useStore.getState().flushHeld() // a message that waits for Undo belongs to the chats of now
                      switchComputer(c.id)
                      startAgain()
                    }}
                  >
                    {c.alwaysOn ? (
                      <Server size={16} aria-hidden="true" />
                    ) : (
                      <Laptop size={16} aria-hidden="true" />
                    )}
                    <span>{c.name}</span>
                  </button>
                ))
              }
            </Popover>
          )}
        </Row>
        {both.can && (
          <Switch
            id="show-both-web"
            title={BOTH_LABEL}
            hint="Puts the networks that are only connected on your computer, such as Snapchat, in one list with those of the Cloud. That computer has to be on, with “Open this computer elsewhere” turned on in its settings."
            checked={both.on}
            onChange={(on) => void both.set(on)}
          />
        )}
      </Group>
      <ThisBrowser />
      {session && (
        <CloudSettings
          load={() => cloudStatus(session)}
          change={(on) => (on ? setCloud(session, true) : without(() => setCloud(session, false)))}
          lock={(locked) =>
            locked ? without(() => lockCloud(session)) : unlockCloud(session, true)
          }
        />
      )}
    </>
  )
}
