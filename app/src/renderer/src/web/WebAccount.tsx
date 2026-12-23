import { useEffect, useState } from 'react'
import type { SyncCloud } from '@/api/types'
import { Group, Row } from '@/features/settings-parts/kit'
import { CloudSettings } from '@/features/sync/Cloud'
import { cloudStatus, computers, lockCloud, setCloud, unlockCloud, type Computer } from './account'
import { signOutOfBrowser } from './runtime'
import { askForComputer, chooseComputer, chosenComputer, loadSession } from './session'

/** The settings page "Account and sync" in the browser. The account itself is managed on a computer. */
export default function WebAccount() {
  const [session] = useState(loadSession)
  const [list, setList] = useState<Computer[]>([])
  const [busy, setBusy] = useState(false)
  const current = chosenComputer()
  useEffect(() => {
    if (session) computers(session).then(setList, () => undefined)
  }, [session])
  /** For what ends the cloud. When its chats are the ones on the screen, the page starts again. */
  const without = async (end: () => Promise<SyncCloud>): Promise<SyncCloud> => {
    const was = session && (await cloudStatus(session))
    const now = await end()
    if (was?.device_id && was.device_id === current) {
      chooseComputer(null)
      location.reload()
    }
    return now
  }
  const mine = list.find((c) => c.id === current)
  const others = list.filter((c) => c.id !== current)
  return (
    <>
      <Group title="Account">
        <Row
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
      <Group title="Computer">
        <Row
          title={mine?.name ?? 'Your computer'}
          hint={
            mine?.alwaysOn
              ? 'Your chats come from this always-on Atrium. You can connect networks to it from here.'
              : 'Your chats come from this computer. It has to be on, with Atrium running.'
          }
        >
          {others.length > 0 && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                askForComputer()
                location.reload()
              }}
            >
              Use another computer
            </button>
          )}
        </Row>
      </Group>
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
