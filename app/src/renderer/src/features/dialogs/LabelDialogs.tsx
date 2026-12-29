import { useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type { Label, LabelHours } from '@/api/types'
import { isComposing } from '@/lib/keys'
import { colorName, LABEL_COLORS } from '@/lib/labels'
import { newTxnId } from '@/lib/id'
import { useStore } from '@/store'
import { setLabels } from '../chatActions'
import { useConversationByKey, Empty, Modal, closeDialog, useAction } from './kit'
import { LABEL_ICONS, LabelIcon } from '@/components/LabelIcon'

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const WEEKDAYS = [1, 2, 3, 4, 5]

function hoursText(label: Label): string | null {
  const h = label.hours
  if (!h) return null
  const days =
    h.days.length === 7
      ? 'every day'
      : [...h.days].sort().join() === WEEKDAYS.join()
        ? 'on weekdays'
        : h.days
            .slice()
            .sort()
            .map((d) => (DAY_NAMES[d] ?? '').slice(0, 3))
            .join(', ')
  return `${h.from} to ${h.to}, ${days}`
}

export function LabelsDialog({ chatKey }: { chatKey: string }) {
  const conversation = useConversationByKey(chatKey)
  const labelMap = useStore((s) => s.labels)
  const labels = useMemo(
    () =>
      Object.values(labelMap).sort(
        (a, b) => a.position - b.position || a.name.localeCompare(b.name),
      ),
    [labelMap],
  )
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(conversation?.labels ?? []))
  const [query, setQuery] = useState('')
  const { busy, error, run } = useAction()

  if (!conversation) return null

  const shown = query.trim()
    ? labels.filter((l) => l.name.toLowerCase().includes(query.trim().toLowerCase()))
    : labels
  const toggle = (id: string): void =>
    setChosen((set) => {
      const next = new Set(set)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const save = (): void =>
    void run(async () => {
      // Labels that were deleted meanwhile are dropped.
      const ids = labels.filter((l) => chosen.has(l.id)).map((l) => l.id)
      await setLabels(conversation.chatIds, ids)
      closeDialog()
    }, 'Could not change the labels. Try again.')

  return (
    <Modal
      label="Labels"
      title={`Labels for ${conversation.title}`}
      sub="Labels group chats from every network."
      width={420}
      fill={labels.length > 0}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <>
          <span className="dlg-extra">
            <button
              type="button"
              className="btn"
              onClick={() =>
                useStore
                  .getState()
                  .openDialog({ type: 'label', chat: { key: chatKey, labels: [...chosen] } })
              }
            >
              New label
            </button>
          </span>
          <button type="button" className="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || labels.length === 0}>
            {busy ? 'Saving…' : 'Done'}
          </button>
        </>
      }
    >
      {labels.length === 0 ? (
        <Empty>
          No labels yet. Make one, such as “Work” or “Family”, to find these chats faster.
        </Empty>
      ) : (
        <>
          {labels.length > 7 && (
            <label className="palette-input">
              <input
                data-autofocus
                value={query}
                placeholder="Search labels…"
                aria-label="Search labels"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposing(e.nativeEvent)) return
                  if (e.key === 'Enter' && shown.length === 1 && shown[0] && query.trim()) {
                    e.preventDefault()
                    toggle(shown[0].id)
                    setQuery('')
                  }
                }}
              />
            </label>
          )}
          <div className="dlg-scroll scroll">
            <ul className="dlg-labels">
              {shown.map((l) => {
                const on = chosen.has(l.id)
                const quiet = hoursText(l)
                return (
                  <li key={l.id}>
                    <label className="dlg-label-row">
                      <input type="checkbox" checked={on} onChange={() => toggle(l.id)} />
                      <span className="dlg-dot" style={{ background: l.color }}>
                        <LabelIcon name={l.icon} size={13} />
                      </span>
                      <span className="truncate">{l.name}</span>
                      {quiet && <span className="dlg-meta">{quiet}</span>}
                    </label>
                  </li>
                )
              })}
              {shown.length === 0 && <Empty>No label matches.</Empty>}
            </ul>
          </div>
        </>
      )}
    </Modal>
  )
}

const defaultHours = (): LabelHours => ({ days: WEEKDAYS, from: '09:00', to: '17:00' })

interface LabelDialogProps {
  label?: Label
  /** The conversation a new label is for, with the labels that were ticked for it. */
  chat?: { key: string; labels: string[] }
}

export function LabelDialog({ label, chat }: LabelDialogProps) {
  const labels = useStore((s) => s.labels)
  const chatIds = useConversationByKey(chat?.key ?? '')?.chatIds
  /** Trying again after an error changes the label that was made, instead of making another. */
  const [id] = useState(() => label?.id ?? newTxnId())
  const [name, setName] = useState(label?.name ?? '')
  const [color, setColor] = useState(label?.color ?? LABEL_COLORS[0] ?? '#0EA5E9')
  const [icon, setIcon] = useState(label?.icon || 'tag')
  const [hours, setHours] = useState<LabelHours | null>(label?.hours ?? null)
  const [hide, setHide] = useState(label?.hide_from_inbox ?? false)
  const [removing, setRemoving] = useState(false)
  const { busy, error, setError, run } = useAction()

  const clash = Object.values(labels).some(
    (l) => l.id !== id && l.name.trim().toLowerCase() === name.trim().toLowerCase(),
  )
  const hoursOk = !hours || (hours.days.length > 0 && hours.from !== hours.to)
  const valid = name.trim() !== '' && !clash && hoursOk

  const save = (): void => {
    if (!valid) return
    void run(async () => {
      const position =
        label?.position ?? Math.max(-1, ...Object.values(labels).map((l) => l.position)) + 1
      const saved = await getClient().saveLabel({
        id,
        name: name.trim(),
        color,
        icon,
        position,
        hide_from_inbox: hide,
        hours: hours ?? undefined,
        snoozed_until: label?.snoozed_until,
      })
      useStore.setState((s) => ({ labels: { ...s.labels, [saved.id]: saved } }))
      if (chat && chatIds) {
        const ticked = chat.labels.filter((x) => useStore.getState().labels[x])
        await setLabels(chatIds, [...ticked, saved.id])
      }
      closeDialog()
    }, 'Could not save the label. Try again.')
  }

  const remove = (): void => {
    if (!label) return
    void run(async () => {
      await getClient().removeLabel(label.id)
      useStore.setState((s) => {
        const { [label.id]: _gone, ...rest } = s.labels
        return {
          labels: rest,
          chats: Object.fromEntries(
            Object.entries(s.chats).map(([id, c]) => [
              id,
              c.labels.includes(label.id)
                ? { ...c, labels: c.labels.filter((x) => x !== label.id) }
                : c,
            ]),
          ),
        }
      })
      closeDialog()
      useStore.getState().showToast(`Label “${label.name}” deleted`, { tone: 'done' })
    }, 'Could not delete the label. Try again.')
  }

  const toggleDay = (d: number): void =>
    setHours((h) => {
      if (!h) return h
      const days = h.days.includes(d) ? h.days.filter((x) => x !== d) : [...h.days, d]
      return { ...h, days: days.sort() }
    })

  return (
    <Modal
      label={label ? 'Edit label' : 'New label'}
      title={label ? 'Edit label' : 'New label'}
      width={460}
      onClose={closeDialog}
      onSubmit={removing ? remove : save}
      busy={busy}
      error={error ?? (clash ? 'You already have a label with this name.' : null)}
      foot={
        removing ? (
          <>
            <span className="dlg-extra">Delete this label? Chats keep everything else.</span>
            <button
              type="button"
              className="btn"
              ref={(el) => el?.focus()}
              onClick={() => setRemoving(false)}
            >
              Keep it
            </button>
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Deleting…' : 'Delete'}
            </button>
          </>
        ) : (
          <>
            {label && (
              <span className="dlg-extra">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setError(null)
                    setRemoving(true)
                  }}
                >
                  Delete
                </button>
              </span>
            )}
            <button type="button" className="btn" onClick={closeDialog}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={busy || !valid}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </>
        )
      }
    >
      <label className="when-field">
        <span>Name</span>
        <input
          className="input"
          data-autofocus
          value={name}
          maxLength={40}
          placeholder="Work, Family, Clients…"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="dlg-options">
        <span className="dlg-label">Colour</span>
        <div className="dlg-swatches" role="radiogroup" aria-label="Colour">
          {LABEL_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              aria-label={colorName(c)}
              title={colorName(c)}
              className="dlg-swatch"
              style={{ background: c }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
      </div>
      <div className="dlg-options">
        <span className="dlg-label">Icon</span>
        <div className="dlg-icons" role="radiogroup" aria-label="Icon">
          {LABEL_ICONS.map((i) => (
            <button
              key={i.name}
              type="button"
              role="radio"
              aria-checked={icon === i.name}
              aria-label={i.label}
              title={i.label}
              className="dlg-icon"
              onClick={() => setIcon(i.name)}
            >
              <i.Icon size={16} />
            </button>
          ))}
        </div>
      </div>
      <label className="dlg-check">
        <input
          type="checkbox"
          checked={hours !== null}
          onChange={(e) => setHours(e.target.checked ? defaultHours() : null)}
        />
        <span>Only active at certain hours</span>
      </label>
      {hours && (
        <div className="dlg-hours">
          <div className="dlg-days" role="group" aria-label="Days">
            {DAYS.map((d, i) => (
              <button
                key={i}
                type="button"
                aria-pressed={hours.days.includes(i)}
                aria-label={DAY_NAMES[i]}
                title={DAY_NAMES[i]}
                onClick={() => toggleDay(i)}
              >
                {d}
              </button>
            ))}
          </div>
          <div className="dlg-row">
            <input
              className="input"
              type="time"
              aria-label="From"
              value={hours.from}
              onChange={(e) => setHours({ ...hours, from: e.target.value })}
            />
            <span>to</span>
            <input
              className="input"
              type="time"
              aria-label="Until"
              value={hours.to}
              onChange={(e) => setHours({ ...hours, to: e.target.value })}
            />
          </div>
          <p className="dlg-meta">
            Outside these hours the chats stay out of your inbox and make no sound. A night shift
            such as 22:00 to 06:00 works too.
          </p>
        </div>
      )}
      <label className="dlg-check">
        <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
        <span>Keep these chats out of the inbox (find them under the label)</span>
      </label>
    </Modal>
  )
}
