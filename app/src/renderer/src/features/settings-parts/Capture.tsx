import { useEffect, useState } from 'react'
import { Problem, Switch } from './kit'

/** Only the desktop app can do this, and Linux has no way to ask for it. */
export function CaptureSetting() {
  const bridge = window.atrium
  const supported = !!bridge && bridge.platform !== 'linux'
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!supported) return
    let live = true
    bridge.getDesktopSettings().then(
      // An older desktop shell does not know it.
      (s) => live && setOn(s.hideFromCapture ?? null),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [bridge, supported])
  if (!supported || on === null) return null
  return (
    <>
      <Switch
        id="hide-from-capture"
        title="Keep Atrium out of screenshots and shared screens"
        brief
        hint="You see Atrium as always, but a screenshot, a recording or a screen you share in a meeting shows nothing of it. That goes for your own screenshots too."
        checked={on}
        onChange={(hideFromCapture) => {
          setError(null)
          bridge.setDesktopSettings({ hideFromCapture }).then(
            (s) => setOn(s.hideFromCapture),
            () => setError('Could not change this setting. Try again.'),
          )
        }}
      />
      {error && (
        <div className="srow">
          <Problem text={error} />
        </div>
      )}
    </>
  )
}
