import { useEffect, useState } from 'react'
import { LOCK_AFTER, lockNow, setBiometrics, setLockAfter, useLock } from '@/lib/appLock'
import { biometricsName, hasBiometrics } from '@/lib/biometrics'
import { keysOf, showCombo } from '@/lib/hotkeys'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useAction } from '../dialogs/kit'
import { PasscodeFlow, type PasscodeTask } from '../lock/PasscodeFlow'
import { Problem, Row, Switch } from './kit'

const AFTER: Record<(typeof LOCK_AFTER)[number], string> = {
  1: '1 minute',
  5: '5 minutes',
  15: '15 minutes',
  60: '1 hour',
  0: 'Only when I lock it',
}

/** The passcode of this device (lib/appLock.ts). */
export function PasscodeSettings() {
  const { on, after } = useLock()
  const keys = useStore((s) => showCombo(keysOf('lock', s.prefs.hotkeys)))
  const [task, setTask] = useState<PasscodeTask | null>(null)
  return (
    <>
      <Row
        id="app-lock"
        title="Lock Atrium with a passcode"
        hint={
          isWebVersion
            ? 'Atrium asks for it when you open it and after you were away. Only in this browser. Notifications then do not say who wrote. It keeps out who picks up your device, not somebody who can read its files.'
            : 'Atrium asks for it when it starts, after you were away and when your computer was locked. Only on this computer. It keeps out who walks by, not somebody who can read your files.'
        }
      >
        {on ? (
          <>
            <button type="button" className="btn" onClick={() => setTask('change')}>
              Change
            </button>
            <button type="button" className="btn" onClick={() => setTask('off')}>
              Turn off
            </button>
          </>
        ) : (
          <button type="button" className="btn primary" onClick={() => setTask('set')}>
            Set a passcode
          </button>
        )}
      </Row>
      {on && (
        <>
          <Row
            id="lock-after"
            title="Lock by itself"
            hint="After this long without doing anything in Atrium. Not during a call."
          >
            <select
              className="input select"
              aria-label="Lock by itself"
              value={after}
              onChange={(e) => setLockAfter(Number(e.target.value))}
            >
              {LOCK_AFTER.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {AFTER[minutes]}
                </option>
              ))}
            </select>
          </Row>
          <Biometrics />
          <Row title="Lock now" hint={keys && `Or press ${keys}.`}>
            <button type="button" className="btn" onClick={() => void lockNow()}>
              Lock
            </button>
          </Row>
        </>
      )}
      {task && <PasscodeFlow task={task} onClose={() => setTask(null)} />}
    </>
  )
}

/** Only where the device has it. */
function Biometrics() {
  const bio = useLock((s) => s.bio)
  const [there, setThere] = useState(false)
  const { busy, run, error } = useAction()
  useEffect(() => {
    let live = true
    void hasBiometrics().then((yes) => live && setThere(yes))
    return () => {
      live = false
    }
  }, [])
  if (!there && !bio) return null
  return (
    <>
      <Switch
        id="lock-biometrics"
        title={`Unlock with ${biometricsName()}`}
        hint="Faster than typing. Your passcode keeps working. Your device does the looking, and only tells Atrium yes or no."
        checked={bio}
        disabled={busy}
        onChange={(on) =>
          void run(async () => {
            if (!(await setBiometrics(on)))
              throw new Error('Your device did not confirm it. Try again.')
          })
        }
      />
      {error && (
        <div className="srow">
          <Problem text={error} />
        </div>
      )}
    </>
  )
}
