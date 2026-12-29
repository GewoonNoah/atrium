import { Play } from 'lucide-react'
import { useNow } from '@/hooks/useNow'
import { clockMinutes, isQuiet, quietHoursEnd } from '@/lib/prefs'
import { SOUNDS, playSound } from '@/lib/sound'
import { formatClock, formatUntil } from '@/lib/time'
import { useStore } from '@/store'
import { isWebVersion } from '@/lib/web'
import { AlertWords } from './AlertWords'
import { ChatNotices } from './ChatNotices'
import { PushSettings } from './PushSettings'
import { Group, Row, Switch } from './kit'

const HOUR = 3_600_000

function quietPresets(now: number): { label: string; until: number }[] {
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(9, 0, 0, 0)
  const monday = new Date(now)
  monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7))
  monday.setHours(9, 0, 0, 0)
  return [
    { label: '1 hour', until: now + HOUR },
    { label: '8 hours', until: now + 8 * HOUR },
    { label: 'Until tomorrow 9:00', until: tomorrow.getTime() },
    { label: 'Until Monday 9:00', until: monday.getTime() },
    { label: 'Until I turn it on', until: -1 },
  ]
}

export function NotificationSettings() {
  const prefs = useStore((s) => s.prefs)
  const now = useNow()
  const { setPref } = useStore.getState()
  const quiet = isQuiet(prefs, now)
  /** Quiet by the clock only: there is nothing to turn back on. */
  const hoursEnd =
    prefs.quietUntil === 0 || (prefs.quietUntil > 0 && prefs.quietUntil <= now)
      ? quietHoursEnd(prefs, now)
      : 0
  const setHour = (key: 'quietFrom' | 'quietTo', value: string): void => {
    if (clockMinutes(value) >= 0) setPref(key, value)
  }
  return (
    <>
      <Group>
        <Switch
          id="notify"
          title="Notify me about new messages"
          brief
          hint="In Atrium itself while you are busy in it, and otherwise as a notification outside it. Muted chats stay quiet."
          checked={prefs.notifications}
          onChange={(v) => setPref('notifications', v)}
        />
        <Switch
          id="preview"
          title="Show message text"
          hint="Turn this off to keep the text out of notifications."
          checked={prefs.notificationPreview}
          disabled={!prefs.notifications}
          onChange={(v) => setPref('notificationPreview', v)}
        />
        <Switch
          id="notify-reactions"
          title="Reactions to your messages"
          hint="Also notify me when someone reacts to something I wrote."
          checked={prefs.notifyReactions}
          disabled={!prefs.notifications}
          onChange={(v) => setPref('notifyReactions', v)}
        />
        <Row id="sound" title="Sound for new messages" hint="Click a sound to hear it.">
          <div className="sounds" role="radiogroup" aria-label="Sound">
            {SOUNDS.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={prefs.sound === s.id}
                onClick={() => {
                  setPref('sound', s.id)
                  playSound(s.id)
                }}
              >
                {s.id !== 'none' && <Play size={12} aria-hidden="true" />} {s.label}
              </button>
            ))}
          </div>
        </Row>
        <Switch
          id="copy-codes"
          title="Copy sign-in codes by themselves"
          brief
          hint={
            isWebVersion
              ? 'A code in a new direct message is ready to paste right away. It replaces what you had copied. In a browser this only works while you are looking at Atrium.'
              : 'A code in a new direct message is ready to paste right away. It replaces what you had copied.'
          }
          checked={prefs.copyCodes}
          onChange={(v) => setPref('copyCodes', v)}
        />
      </Group>
      {isWebVersion && <PushSettings />}
      <Group title="Do not disturb">
        <Row
          id="quiet"
          title={quiet ? 'Quiet right now' : 'Pause notifications'}
          hint={
            hoursEnd
              ? `Quiet hours: no sounds or notifications until ${formatClock(hoursEnd)}.`
              : quiet
                ? prefs.quietUntil === -1
                  ? 'No sounds or notifications until you turn them on.'
                  : `No sounds or notifications until ${formatUntil(prefs.quietUntil, now)}.`
                : 'Nothing is shown or played while paused. Messages still arrive.'
          }
          stacked
        >
          {!hoursEnd && (
            <div className="chips-row">
              {quiet ? (
                <button type="button" className="btn" onClick={() => setPref('quietUntil', 0)}>
                  Turn notifications back on
                </button>
              ) : (
                quietPresets(now).map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className="chip"
                    onClick={() => setPref('quietUntil', p.until)}
                  >
                    {p.label}
                  </button>
                ))
              )}
            </div>
          )}
        </Row>
        <Switch
          id="quiet-hours"
          title="Quiet hours"
          hint="No sounds or notifications between two times, every day. Messages still arrive."
          checked={prefs.quietHours}
          onChange={(v) => setPref('quietHours', v)}
        />
        {prefs.quietHours && (
          <Row
            title="From and until"
            hint="An end before the start is the next morning, such as 22:00 to 07:00."
          >
            <div className="quiet-hours">
              <input
                className="input"
                type="time"
                aria-label="Quiet from"
                value={prefs.quietFrom}
                onChange={(e) => setHour('quietFrom', e.target.value)}
              />
              <span aria-hidden="true">–</span>
              <input
                className="input"
                type="time"
                aria-label="Quiet until"
                value={prefs.quietTo}
                onChange={(e) => setHour('quietTo', e.target.value)}
              />
            </div>
          </Row>
        )}
      </Group>
      <Group title="Exceptions">
        <AlertWords />
        <Switch
          id="channels"
          title="Channels among your chats"
          brief
          hint="Shows channels you follow in All chats and notifies you about them. Off: they are only in their own list."
          checked={prefs.channelsInInbox}
          onChange={(v) => setPref('channelsInInbox', v)}
        />
      </Group>
      <ChatNotices />
    </>
  )
}
