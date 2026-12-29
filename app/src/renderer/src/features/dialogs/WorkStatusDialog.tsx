import { useCallback, useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { Availability, AwayReply, WorkStatus } from '@/api/types'
import { useNetwork } from '@/components/NetworkBadge'
import { useStore } from '@/store'
import { Switch } from '../settings-parts/kit'
import { localInput } from './When'
import { Buttons, ErrorLine, Loading, Modal, closeDialog, errorMessage, useAction } from './kit'

/** Networks where colleagues see a status that Atrium can change. */
export const hasWorkStatus = (network: string): boolean => network === 'teams'

const MAX_NOTE = 280
const DAY = 86_400_000

export const WORK_STATUSES: { value: Availability; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'available', label: 'Available' },
  { value: 'busy', label: 'Busy' },
  { value: 'do_not_disturb', label: 'Do not disturb' },
  { value: 'be_right_back', label: 'Be right back' },
  { value: 'away', label: 'Away' },
  { value: 'offline', label: 'Appear offline' },
]

/** Tomorrow at midnight, for a week: what somebody who goes away mostly means. */
function nextWeek(): { from: number; until: number } {
  const start = new Date()
  start.setHours(24, 0, 0, 0)
  return { from: start.getTime(), until: start.getTime() + 7 * DAY }
}

const timeOf = (value: string): number => (value ? new Date(value).getTime() : 0)

/** What colleagues see: the status, a message with it, and the answer while you are away. */
export function WorkStatusDialog({ accountId }: { accountId: string }) {
  const network = useStore((s) => s.accounts[accountId]?.network ?? 'teams')
  const { name } = useNetwork(network)
  const [before, setBefore] = useState<WorkStatus | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [picked, setPicked] = useState<Availability | null>(null)
  const [note, setNote] = useState('')
  const [away, setAway] = useState<AwayReply | undefined>()
  const { busy, error, run } = useAction()

  const load = useCallback(() => {
    setFailed(null)
    getClient()
      .workStatus(accountId)
      .then((now) => {
        setBefore(now)
        setNote(now.note)
        setAway(now.away)
      })
      .catch((e: unknown) => setFailed(errorMessage(e, 'Could not load your status.')))
  }, [accountId])
  useEffect(load, [load])

  const newAway = away && JSON.stringify(away) !== JSON.stringify(before?.away) ? away : undefined
  const newNote = before && note.trim() !== before.note ? note.trim() : undefined
  const changed = picked !== null || newNote !== undefined || newAway !== undefined
  const wrongTimes = !!away?.on && away.until !== undefined && !(away.until > (away.from ?? 0))
  const incomplete = !!newAway?.on && (!newAway.text.trim() || wrongTimes)

  const save = (): void => {
    if (!changed || incomplete) return
    void run(async () => {
      await getClient().setWorkStatus(accountId, {
        availability: picked ?? undefined,
        note: newNote,
        away: newAway,
      })
      closeDialog()
      useStore.getState().showToast('Status changed', { tone: 'done' })
    }, 'Could not change your status. Try again.')
  }
  const patch = (p: Partial<AwayReply>): void => setAway((a) => a && { ...a, ...p })
  const shown = picked ?? before?.availability

  return (
    <Modal
      label="Status"
      title={`Your status on ${name}`}
      sub="This is what your colleagues see."
      width={480}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons onClose={closeDialog} label="Save" busy={busy} disabled={!changed || incomplete} />
      }
    >
      {failed && (
        <>
          <ErrorLine text={failed} />
          <button type="button" className="btn" onClick={load}>
            Try again
          </button>
        </>
      )}
      {!before && !failed && <Loading text="Loading your status…" />}
      {before && (
        <div className="work-status">
          <div className="work-choices" role="group" aria-label="Status">
            {WORK_STATUSES.map((c) => (
              <button
                type="button"
                className="btn"
                key={c.value}
                aria-pressed={shown === c.value}
                onClick={() => setPicked(c.value)}
              >
                {c.label}
              </button>
            ))}
          </div>
          <label className="field-label">
            <span>Status message</span>
            <input
              className="input"
              value={note}
              maxLength={MAX_NOTE}
              placeholder="In the office until four"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {away ? (
            <>
              <Switch
                title="Automatic replies"
                hint="Everyone who sends you a message or mail gets this answer."
                checked={away.on}
                onChange={(on) => patch({ on })}
              />
              {away.on && (
                <>
                  <label className="field-label">
                    <span>Answer</span>
                    <textarea
                      className="input dlg-textarea"
                      rows={4}
                      value={away.text}
                      onChange={(e) => patch({ text: e.target.value })}
                    />
                  </label>
                  <label className="field-label">
                    <span>Answer for people outside your organisation</span>
                    <textarea
                      className="input dlg-textarea"
                      rows={3}
                      value={away.outside ?? ''}
                      placeholder="The same answer"
                      onChange={(e) => patch({ outside: e.target.value })}
                    />
                  </label>
                  <Switch
                    title="Only between two dates"
                    checked={away.until !== undefined}
                    onChange={(on) =>
                      patch(on ? nextWeek() : { from: undefined, until: undefined })
                    }
                  />
                  {away.until !== undefined && (
                    <div className="work-times">
                      <label className="field-label">
                        <span>From</span>
                        <input
                          className="input"
                          type="datetime-local"
                          value={away.from ? localInput(away.from) : ''}
                          onChange={(e) => patch({ from: timeOf(e.target.value) })}
                        />
                      </label>
                      <label className="field-label">
                        <span>Until</span>
                        <input
                          className="input"
                          type="datetime-local"
                          value={away.until ? localInput(away.until) : ''}
                          onChange={(e) => patch({ until: timeOf(e.target.value) })}
                        />
                      </label>
                    </div>
                  )}
                  {wrongTimes && <ErrorLine text="The end must be after the start." />}
                </>
              )}
            </>
          ) : (
            <p className="fine">
              Atrium cannot see automatic replies for this account. Your organisation may not allow
              it.
            </p>
          )}
        </div>
      )}
    </Modal>
  )
}
