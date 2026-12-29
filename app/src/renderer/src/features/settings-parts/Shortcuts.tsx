import { RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { DesktopSettings } from '@shared/ipc'
import {
  HOTKEYS,
  allKeysOf,
  comboOf,
  findHotkey,
  hotkeysHere,
  keysOf,
  showCombo,
  toAccelerator,
  type HotkeyId,
} from '@/lib/hotkeys'
import { isMac } from '@/lib/keys'
import { useStore } from '@/store'
import { ActionSettings } from './Actions'
import { Group, Problem, hasBridge } from './kit'

const GROUPS = ['On a message', 'Write', 'Move around', 'Tidy up', 'App'] as const
const GROUP_HINTS: Partial<Record<(typeof GROUPS)[number], string>> = {
  'On a message': 'For the message you point at, or walked to with the arrow keys.',
  'Move around': 'Two letters are pressed one after the other: first G, then the other.',
}
const FORBIDDEN = new Set(['enter', 'tab', 'escape', 'backspace', 'delete'])

/** Catches the next key combination, before anything else in the app sees it. */
function useRecorder(
  active: boolean,
  onCombo: (combo: string) => void,
  onCancel: () => void,
): void {
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') return onCancel()
      const combo = comboOf(event)
      if (combo) onCombo(combo)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, onCombo, onCancel])
}

export function ShortcutSettings() {
  const custom = useStore((s) => s.prefs.hotkeys)
  const { setPref } = useStore.getState()
  const [recording, setRecording] = useState<HotkeyId | null>(null)
  const [pending, setPending] = useState<{ id: HotkeyId; combo: string; clash: HotkeyId } | null>(
    null,
  )
  const [problem, setProblem] = useState<string | null>(null)

  const stop = (): void => {
    setRecording(null)
    setPending(null)
    setProblem(null)
  }
  const apply = (id: HotkeyId, combo: string, clash?: HotkeyId): void => {
    const next = { ...custom, [id]: combo }
    if (clash) next[clash] = ''
    setPref('hotkeys', next)
    stop()
  }
  useRecorder(
    recording !== null && pending === null,
    (combo) => {
      if (!recording) return
      if (FORBIDDEN.has(combo))
        return setProblem('Pick a different key. This one is needed elsewhere.')
      const clash = findHotkey(combo, custom)
      if (clash && clash !== recording) {
        setProblem(null)
        setPending({ id: recording, combo, clash })
      } else apply(recording, combo)
    },
    stop,
  )

  const reset = (id: HotkeyId): void => {
    const next = { ...custom }
    delete next[id]
    setPref('hotkeys', next)
  }
  const label = (id: HotkeyId): string => HOTKEYS.find((h) => h.id === id)?.label ?? id

  return (
    <>
      <ActionSettings />
      <Group
        title="Shortcuts"
        hint="Click a shortcut to change it. Single letters only work when you are not typing."
      >
        <GlobalHotkey />
      </Group>
      {GROUPS.map((group) => (
        <Group key={group} title={group} hint={GROUP_HINTS[group]} fold>
          {hotkeysHere
            .filter((h) => h.group === group)
            .map((h) => {
              const keys = keysOf(h.id, custom)
              const also = allKeysOf(h.id, custom)[1]
              const changed = h.id in custom
              const active = recording === h.id
              return (
                <div className="srow" key={h.id} id={`s-hotkey-${h.id}`}>
                  <div className="srow-text">
                    <b>{h.label}</b>
                    {also && <span>{`Or ${showCombo(also)}`}</span>}
                    {active && pending && (
                      <span className="warn">
                        {showCombo(pending.combo)} is already used for “{label(pending.clash)}”.
                      </span>
                    )}
                    {active && problem && <Problem text={problem} />}
                  </div>
                  <div className="srow-actions">
                    {active && pending ? (
                      <>
                        <button type="button" className="btn" onClick={stop}>
                          Keep as is
                        </button>
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => apply(pending.id, pending.combo, pending.clash)}
                        >
                          Use anyway
                        </button>
                      </>
                    ) : active ? (
                      <button type="button" className="keybtn recording" onClick={stop}>
                        Press the new keys… (Esc cancels)
                      </button>
                    ) : (
                      <>
                        {changed && (
                          <button
                            type="button"
                            className="icon-btn small"
                            aria-label={`Reset ${h.label}`}
                            title="Back to the original"
                            onClick={() => reset(h.id)}
                          >
                            <RotateCcw size={14} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="keybtn"
                          aria-label={`${h.label}: ${keys ? showCombo(keys) : 'none'}. Change`}
                          onClick={() => {
                            stop()
                            setRecording(h.id)
                          }}
                        >
                          {keys ? <span className="kbd">{showCombo(keys)}</span> : 'Not set'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
        </Group>
      ))}
      {Object.keys(custom).length > 0 && (
        <button type="button" className="btn" onClick={() => setPref('hotkeys', {})}>
          Reset all shortcuts
        </button>
      )}
    </>
  )
}

function showAccelerator(accelerator: string): string {
  return accelerator
    .replace('CommandOrControl', isMac ? '⌘' : 'Ctrl')
    .replace('Control', 'Ctrl')
    .replace(/\+/g, isMac ? '' : '+')
}

/** A shortcut that works from any app, through the desktop shell. */
function GlobalHotkey() {
  const supported = hasBridge('getDesktopSettings') && hasBridge('setDesktopSettings')
  const [settings, setSettings] = useState<DesktopSettings | null>(null)
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (supported)
      void window.atrium
        ?.getDesktopSettings()
        .then(setSettings)
        .catch(() => undefined)
  }, [supported])

  const save = async (value: string): Promise<void> => {
    setRecording(false)
    setError(null)
    try {
      setSettings(await window.atrium!.setDesktopSettings({ globalHotkey: value }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That shortcut cannot be used.')
    }
  }
  useRecorder(
    recording,
    (combo) => {
      if (!combo.includes('mod') && !combo.includes('alt') && !combo.includes('ctrl')) {
        return setError('Add Ctrl, Alt or ⌘ so it does not clash with typing.')
      }
      void save(toAccelerator(combo))
    },
    () => setRecording(false),
  )

  if (!supported || !settings) return null
  return (
    <div className="srow" id="s-global-hotkey">
      <div className="srow-text">
        <b>Show Atrium from anywhere</b>
        <span>Works even when another app is in front.</span>
        {error && <Problem text={error} />}
      </div>
      <div className="srow-actions">
        {settings.globalHotkey && !recording && (
          <button type="button" className="btn" onClick={() => void save('')}>
            Turn off
          </button>
        )}
        <button
          type="button"
          className={`keybtn${recording ? ' recording' : ''}`}
          onClick={() => {
            setError(null)
            setRecording((r) => !r)
          }}
        >
          {recording ? (
            'Press the new keys… (Esc cancels)'
          ) : settings.globalHotkey ? (
            <span className="kbd">{showAccelerator(settings.globalHotkey)}</span>
          ) : (
            'Not set'
          )}
        </button>
      </div>
    </div>
  )
}
