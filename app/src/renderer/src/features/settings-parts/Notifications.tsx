import { Play } from 'lucide-react'
import { useMemo } from 'react'
import type { Chat, ChatPatch } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { useNow } from '@/hooks/useNow'
import { isMuted } from '@/lib/chats'
import { isQuiet } from '@/lib/prefs'
import { SOUNDS, playSound, type SoundId } from '@/lib/sound'
import { formatWake } from '@/lib/time'
import { useStore } from '@/store'
import { isWebVersion } from '@/lib/web'
import { AlertWords } from './AlertWords'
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

type Mode = 'all' | 'mentions' | 'muted' | 'low'

const modeOf = (c: Chat, now: number): Mode =>
  isMuted(c, now) ? 'muted' : c.low_priority ? 'low' : c.mentions_only ? 'mentions' : 'all'

const PATCHES: Record<Mode, ChatPatch> = {
  all: { muted_until: null, mentions_only: false, low_priority: false },
  mentions: { muted_until: null, mentions_only: true, low_priority: false },
  muted: { muted_until: -1, mentions_only: false, low_priority: false },
  low: { muted_until: null, mentions_only: false, low_priority: true },
}

export function NotificationSettings() {
  const prefs = useStore((s) => s.prefs)
  const chats = useStore((s) => s.chats)
  const now = useNow()
  const { setPref, setChatPref, patchChats } = useStore.getState()
  const quiet = isQuiet(prefs, now)
  const exceptions = useMemo(
    () =>
      Object.values(chats)
        .filter(
          (c) =>
            !c.archived &&
            (modeOf(c, now) !== 'all' || prefs.chats[`chat:${c.id}`]?.sound !== undefined),
        )
        .sort((a, b) => a.title.localeCompare(b.title)),
    [chats, prefs.chats, now],
  )

  return (
    <>
      <Group>
        <Switch
          id="notify"
          title="Notify me about new messages"
          hint="Only while Atrium is in the background. Muted chats stay quiet."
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
        <Switch
          id="channels"
          title="Channels among your chats"
          hint="Shows channels you follow in All chats and notifies you about them. Off: they are only in their own list."
          checked={prefs.channelsInInbox}
          onChange={(v) => setPref('channelsInInbox', v)}
        />
      </Group>
      {isWebVersion && <PushSettings />}
      <AlertWords />
      <Group title="Sound">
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
      </Group>
      {window.atrium && (
        <Group title="Sign-in codes">
          <Switch
            id="copy-codes"
            title="Copy sign-in codes by themselves"
            hint="A code in a new direct message is ready to paste right away. It replaces what you had copied."
            checked={prefs.copyCodes}
            onChange={(v) => setPref('copyCodes', v)}
          />
        </Group>
      )}
      <Group title="Do not disturb">
        <Row
          id="quiet"
          title={quiet ? 'Quiet right now' : 'Pause notifications'}
          hint={
            quiet
              ? prefs.quietUntil === -1
                ? 'No sounds or notifications until you turn them on.'
                : `No sounds or notifications until ${formatWake(prefs.quietUntil, now).replace(/^(at|om|um) /, '')}.`
              : 'Nothing is shown or played while paused. Messages still arrive.'
          }
          stacked
        >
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
        </Row>
      </Group>
      <Group title="Chats with their own settings">
        {exceptions.length === 0 ? (
          <div className="srow stacked">
            <div className="srow-text">
              <span>
                Every chat follows the settings above. Mute a chat from its menu to see it here.
              </span>
            </div>
          </div>
        ) : (
          exceptions.map((c) => {
            const key = `chat:${c.id}`
            return (
              <div className="srow account" key={c.id}>
                <Avatar
                  name={c.title}
                  seed={c.id}
                  url={c.avatar_url}
                  size={28}
                  networks={[c.network]}
                />
                <div className="srow-text">
                  <b className="truncate">{c.title}</b>
                </div>
                <div className="srow-actions">
                  <select
                    className="input select"
                    aria-label={`Notifications for ${c.title}`}
                    value={modeOf(c, now)}
                    onChange={(e) => void patchChats([c.id], PATCHES[e.target.value as Mode])}
                  >
                    <option value="all">All messages</option>
                    <option value="mentions">Mentions only</option>
                    <option value="muted">Muted</option>
                    <option value="low">Low priority</option>
                  </select>
                  <select
                    className="input select"
                    aria-label={`Sound for ${c.title}`}
                    value={prefs.chats[key]?.sound ?? ''}
                    onChange={(e) =>
                      setChatPref(key, {
                        sound: (e.target.value || undefined) as SoundId | undefined,
                      })
                    }
                  >
                    <option value="">Usual sound</option>
                    {SOUNDS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )
          })
        )}
      </Group>
    </>
  )
}
