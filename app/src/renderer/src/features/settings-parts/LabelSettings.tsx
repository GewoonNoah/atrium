import { ArrowDown, ArrowUp, Pencil, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import { LabelIcon } from '@/components/LabelIcon'
import { useStore } from '@/store'
import { Group, Problem } from './kit'

export function LabelSettings() {
  const labelMap = useStore((s) => s.labels)
  const list = useMemo(
    () =>
      Object.values(labelMap).sort(
        (a, b) => a.position - b.position || a.name.localeCompare(b.name),
      ),
    [labelMap],
  )
  const [error, setError] = useState<string | null>(null)

  const move = async (index: number, delta: number): Promise<void> => {
    const next = [...list]
    const [item] = next.splice(index, 1)
    if (!item) return
    next.splice(index + delta, 0, item)
    setError(null)
    const before = useStore.getState().labels
    useStore.setState((s) => ({
      labels: {
        ...s.labels,
        ...Object.fromEntries(next.map((l, i) => [l.id, { ...l, position: i }])),
      },
    }))
    try {
      await Promise.all(
        next.map((l, i) =>
          l.position === i ? null : getClient().saveLabel({ ...l, position: i }),
        ),
      )
    } catch {
      useStore.setState({ labels: before })
      setError('Could not change the order. Try again.')
    }
  }

  return (
    <>
      <Group title="Labels" hint="Group chats from every network, such as Work or Family.">
        {list.length === 0 && (
          <div className="srow stacked">
            <div className="srow-text">
              <b>No labels yet</b>
              <span>Labels group chats from every network, such as Work or Family.</span>
            </div>
          </div>
        )}
        {list.map((l, i) => (
          <div className="srow account" key={l.id}>
            <span className="dlg-dot" style={{ background: l.color }}>
              <LabelIcon name={l.icon} size={13} />
            </span>
            <div className="srow-text">
              <b className="truncate">{l.name}</b>
              {(l.hours || l.hide_from_inbox) && (
                <span>
                  {l.hours ? `Active ${l.hours.from} to ${l.hours.to}` : ''}
                  {l.hours && l.hide_from_inbox ? ' · ' : ''}
                  {l.hide_from_inbox ? 'Kept out of the inbox' : ''}
                </span>
              )}
            </div>
            <div className="srow-actions">
              <button
                type="button"
                className="icon-btn"
                aria-label={`Move ${l.name} up`}
                disabled={i === 0}
                onClick={() => void move(i, -1)}
              >
                <ArrowUp size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Move ${l.name} down`}
                disabled={i === list.length - 1}
                onClick={() => void move(i, 1)}
              >
                <ArrowDown size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Edit ${l.name}`}
                onClick={() => useStore.getState().openDialog({ type: 'label', label: l })}
              >
                <Pencil size={16} />
              </button>
            </div>
          </div>
        ))}
        <div className="srow srow-foot">
          <button
            type="button"
            className="btn"
            id="s-new-label"
            onClick={() => useStore.getState().openDialog({ type: 'label' })}
          >
            <Plus size={15} aria-hidden="true" /> New label
          </button>
        </div>
      </Group>
      {error && <Problem text={error} />}
    </>
  )
}
