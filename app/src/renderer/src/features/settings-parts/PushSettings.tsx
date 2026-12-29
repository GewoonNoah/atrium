import { useEffect, useState } from 'react'
import { useStore } from '@/store'
import {
  pushOff,
  pushOn,
  pushState,
  pushSupport,
  testPush,
  type PushState,
  type PushSupport,
} from '@/web/push'
import { errorMessage } from '../dialogs/kit'
import { Group, Problem, Row, Switch } from './kit'

const WHY: Record<Exclude<PushSupport, 'ok'>, string> = {
  install:
    'On an iPhone or iPad this works from the home screen: press Share, then Add to Home Screen, open Atrium there and sign in with “Stay signed in”.',
  stay: 'Sign out and in again with “Stay signed in” first. Without it this browser forgets you when the tab closes.',
  blocked:
    'This browser blocks notifications of Atrium. Allow them in the settings of the browser for this page.',
  none: 'This browser cannot show notifications while Atrium is closed.',
}

/** Notifications of a phone or browser, also when Atrium is not open in it. */
export function PushSettings() {
  const [support, setSupport] = useState(pushSupport)
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (support !== 'ok') return
    let live = true
    pushState().then(
      (s) => live && setState(s),
      (e: unknown) =>
        live && setError(errorMessage(e, 'This Atrium cannot send notifications yet')),
    )
    return () => {
      live = false
    }
  }, [support])

  const change = (work: () => Promise<void>, next: PushState): void => {
    setBusy(true)
    setError(null)
    work()
      .then(
        () => setState(next),
        (e: unknown) => {
          setError(errorMessage(e))
          setSupport(pushSupport())
        },
      )
      .finally(() => setBusy(false))
  }

  if (support !== 'ok')
    return (
      <Group title="On this device">
        <Row id="push" title="Notifications on this device" hint={WHY[support]} />
      </Group>
    )
  const now: PushState = state ?? { on: false, preview: true, mail: null, events: null }
  return (
    <Group title="On this device">
      <Switch
        id="push"
        title="Notifications on this device"
        hint="Also when Atrium is not open here. Muted chats stay quiet, and what you read elsewhere at once does not come. Your Atrium has to be on: the one in the cloud, on a server or on your computer."
        checked={now.on}
        disabled={busy || !state}
        onChange={(on) => change(() => (on ? pushOn(now) : pushOff()), { ...now, on })}
      />
      {now.mail !== null && (
        <Switch
          title="Also for new mail"
          hint="Of every mailbox that has its notifications on. Your computer looks for the mail, so it has to be on with Atrium open."
          checked={now.mail}
          disabled={busy || !now.on}
          onChange={(mail) => change(() => pushOn({ ...now, mail }), { ...now, mail })}
        />
      )}
      {now.events !== null && (
        <Switch
          title="Also before an event"
          hint="As long before as you chose in the calendar. Leave this off when the calendar of your phone tells you already."
          checked={now.events}
          disabled={busy || !now.on}
          onChange={(events) => change(() => pushOn({ ...now, events }), { ...now, events })}
        />
      )}
      <Switch
        title="Show message text on this device"
        hint="The text is sealed on the way: the notification service of your phone or browser cannot read it. Anyone who sees this screen can."
        checked={now.preview}
        disabled={busy || !now.on}
        onChange={(preview) => change(() => pushOn({ ...now, preview }), { ...now, preview })}
      />
      {now.on && (
        <Row title="Try it" hint="Sends one notification to this device.">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              change(
                () =>
                  testPush().then(() =>
                    useStore.getState().showToast('Notification sent', { tone: 'done' }),
                  ),
                now,
              )
            }
          >
            Send a test
          </button>
        </Row>
      )}
      {error && <Problem text={error} />}
    </Group>
  )
}
