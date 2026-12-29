import { ChevronRight, Eye, Tag, Timer, Volume2 } from 'lucide-react'
import { useMemo } from 'react'
import { getClient } from '@/api/session'
import type { Chat } from '@/api/types'
import { useNetwork } from '@/components/NetworkBadge'
import { Tick } from '@/components/Tick'
import { labelsOf } from '@/lib/labels'
import type { Conversation } from '@/lib/merge'
import { privacyOf } from '@/lib/prefs'
import { useSounds } from '@/hooks/useSounds'
import { playSound, type SoundId } from '@/lib/sound'
import { useStore } from '@/store'
import { isMentionsOnly } from '../chatActions'
import { LabelIcon } from '../labelIcon'

function LabelsRow({ conversation }: { conversation: Conversation }) {
  const labelsById = useStore((s) => s.labels)
  const labels = useMemo(
    () => labelsOf(conversation.labels, labelsById),
    [conversation.labels, labelsById],
  )
  return (
    <button
      type="button"
      className="field-row panel-labels"
      onClick={() => useStore.getState().openDialog({ type: 'labels', key: conversation.key })}
    >
      <Tag size={15} aria-hidden="true" />
      <span>Labels</span>
      <span className="panel-value">
        {labels.length === 0
          ? 'Add'
          : labels.map((l) => (
              <span key={l.id} className="label-chip">
                <LabelIcon label={l} size={11} />
                <span className="truncate">{l.name}</span>
              </span>
            ))}
      </span>
      <ChevronRight size={14} aria-hidden="true" />
    </button>
  )
}

function durationLabel(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)} minutes`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} hours`
  const days = Math.round(seconds / 86_400)
  return days === 1 ? '24 hours' : `${days} days`
}

/** How this chat behaves, in the details panel and on the screen to edit a chat. */
export function ChatPreferences({
  conversation: c,
  withLabels = false,
}: {
  conversation: Conversation
  withLabels?: boolean
}) {
  const incognito = useStore((s) => !privacyOf(s.prefs, c.key).receipts)
  const typing = useStore((s) => privacyOf(s.prefs, c.key).typing)
  const sound = useStore((s) => s.prefs.chats[c.key]?.sound ?? '')
  const sounds = useSounds(sound)
  const globalSound = useStore((s) => s.prefs.sound)
  const { setChatPref, toggleIncognito, changeChat } = useStore.getState()
  const timers = c.chats.filter((chat) => (chat.capabilities.disappearing?.length ?? 0) > 0)

  return (
    <section>
      <h3 className="section-label">This chat</h3>
      <div className="panel-card">
        {withLabels && <LabelsRow conversation={c} />}
        <div className="switch-row">
          <Eye size={15} aria-hidden="true" />
          <span className="switch-text">
            <span>Read privately</span>
            <span>
              {incognito && typing
                ? 'Others do not see that you read, but do see that you type.'
                : 'Others do not see that you read or type.'}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={incognito}
            aria-label="Read privately"
            className="switch"
            onClick={() => toggleIncognito(c.key)}
          >
            <Tick />
          </button>
        </div>
        <label className="field-row">
          <Volume2 size={15} aria-hidden="true" />
          <span>Notification sound</span>
          <select
            className="select"
            value={sound}
            onChange={(e) => {
              const value = e.target.value as SoundId | ''
              setChatPref(c.key, { sound: value || undefined })
              playSound(value || globalSound)
            }}
          >
            <option value="">Default</option>
            {sounds.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {timers.map((chat) => (
          <DisappearingRow
            key={chat.id}
            chat={chat}
            named={timers.length > 1}
            onChange={(seconds) =>
              void changeChat(
                getClient().setDisappearing(chat.id, seconds),
                seconds === 0
                  ? 'Messages stay for good'
                  : `Messages disappear after ${durationLabel(seconds)}`,
              )
            }
          />
        ))}
      </div>
      {c.kind !== 'dm' && isMentionsOnly(c) && (
        <p className="panel-hint">You only get notified when someone mentions you.</p>
      )}
    </section>
  )
}

function DisappearingRow(props: {
  chat: Chat
  named: boolean
  onChange: (seconds: number) => void
}) {
  const { chat } = props
  const { name } = useNetwork(chat.network)
  const options = chat.capabilities.disappearing ?? []
  const values = options.includes(chat.disappearing) ? options : [...options, chat.disappearing]
  return (
    <label className="field-row">
      <Timer size={15} aria-hidden="true" />
      <span>{props.named ? `Disappearing messages on ${name}` : 'Disappearing messages'}</span>
      <select
        className="select"
        value={chat.disappearing}
        onChange={(e) => props.onChange(Number(e.target.value))}
      >
        <option value={0}>Off</option>
        {values
          .filter((v) => v > 0)
          .sort((a, b) => a - b)
          .map((v) => (
            <option key={v} value={v}>
              {durationLabel(v)}
            </option>
          ))}
      </select>
    </label>
  )
}
