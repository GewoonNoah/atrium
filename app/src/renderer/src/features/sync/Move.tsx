import { CircleAlert, CircleCheck } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { SyncMove, SyncMoveChoice, SyncSource } from '@/api/types'
import { NetworkBadge } from '@/components/NetworkBadge'
import { td } from '@/lib/i18n'
import { networkInfo } from '@/lib/networks'
import { formatFileSize } from '@/lib/time'
import { useStore } from '@/store'
import { Modal } from '../dialogs/kit'
import { Group, Row } from '../settings-parts/kit'
import { useSubmit } from './authKit'
import { syncError } from './forms'

const LOOK_AGAIN = 1500
const LOOK_FOR_SERVERS = 10_000

const nameOf = (id: string): string => networkInfo(useStore.getState().networks, id).name
const names = (networks: string[]): string => networks.map(nameOf).join(', ')

/** How far a move is, in words. */
export function moveLine(m: SyncMove): { title: string; hint: string; percent?: number } {
  const list = names(m.networks)
  switch (m.state) {
    case 'sending': {
      const percent = m.total ? Math.floor((100 * m.sent) / m.total) : m.copied
      return {
        title: `Moving ${list}`,
        hint: m.total
          ? `Step 2 of 3: ${percent}% sent (${formatFileSize(m.sent)} of ${formatFileSize(m.total)}). Keep Atrium open. New messages come in when it is done.`
          : `Step 1 of 3: ${percent}% of the chats copied. Keep Atrium open. New messages come in when it is done.`,
        percent,
      }
    }
    case 'waiting':
      return {
        title: `Waiting for ${m.to ?? ''}`,
        hint: `Everything was sent, but there is no answer yet. Until there is, ${list} stays off here, because a sign-in that is used in two places is signed out.`,
      }
    default:
      if (m.placed)
        return {
          title: `Moving ${list}`,
          hint: `Step 3 of 3: everything was sent, and ${m.placed}% is in its place.`,
          percent: m.placed,
        }
      return {
        title: `Moving ${list}`,
        hint: 'Step 3 of 3: everything was sent and is being put in its place.',
      }
  }
}

/** Takes the accounts of this computer to the always-on Atrium. Only in the desktop app. */
export function MoveAccounts() {
  const [move, setMove] = useState<SyncMove | null>(null)
  const [hosts, setHosts] = useState<SyncSource[]>([])
  const [to, setTo] = useState<SyncSource | null>(null)
  const [taking, setTaking] = useState(false)
  const active = Boolean(move?.state) || (move?.files ?? 0) > 0
  const look = useCallback(() => {
    getClient()
      .syncMove()
      .then(setMove)
      .catch(() => undefined) // an older core, or it is starting again
  }, [])
  useEffect(() => {
    look()
    const t = setInterval(look, active ? LOOK_AGAIN : LOOK_FOR_SERVERS)
    return () => clearInterval(t)
  }, [look, active])
  useEffect(() => {
    let alive = true
    const find = (): void => {
      getClient()
        .syncSources()
        .then((l) => alive && setHosts(l.filter((h) => h.always_on)))
        .catch(() => undefined)
    }
    find()
    const t = setInterval(find, LOOK_FOR_SERVERS)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])
  if (!move || (hosts.length === 0 && !active && !move.error)) return null
  const line = move.state ? moveLine(move) : null
  return (
    <Group title="Move your accounts">
      {line ? (
        <Row
          title={line.title}
          hint={
            <>
              {line.hint}
              {line.percent !== undefined && (
                <progress
                  className="move-progress"
                  aria-label="Progress of the move"
                  max={100}
                  value={line.percent}
                />
              )}
            </>
          }
        >
          {move.state === 'finishing' && <span className="spinner" aria-hidden="true" />}
          {move.state === 'sending' && (
            <button className="btn" type="button" onClick={() => void stop().finally(look)}>
              Stop
            </button>
          )}
          {move.state === 'waiting' && (
            <button className="btn" type="button" onClick={() => setTaking(true)}>
              Use them here again…
            </button>
          )}
        </Row>
      ) : (
        hosts.map((h) => (
          <Row
            key={h.id}
            title={`Move the accounts of this computer to ${h.name}`}
            hint="Your sign-ins and chats go along, so you do not have to connect anything again. After that they work there and no longer on this computer."
          >
            <button className="btn" type="button" onClick={() => setTo(h)}>
              Move…
            </button>
          </Row>
        ))
      )}
      {move.error && !move.state && (
        <p className="sproblem" role="alert">
          <CircleAlert size={14} aria-hidden="true" /> {td(move.error)}. Your accounts still work on
          this computer.
        </p>
      )}
      {move.files > 0 && !move.state && (
        <Row
          title="Your chats have moved"
          hint={`Photos and other files follow while Atrium is open: ${move.files} to go.`}
        >
          <CircleCheck size={16} aria-hidden="true" />
        </Row>
      )}
      {to && (
        <MoveDialog
          to={to}
          onClose={() => {
            setTo(null)
            look()
          }}
        />
      )}
      {taking && (
        <TakeBackDialog
          name={move.to ?? ''}
          onClose={() => {
            setTaking(false)
            look()
          }}
        />
      )}
    </Group>
  )
}

const stop = (): Promise<unknown> =>
  getClient()
    .syncStopMove()
    .catch(() => undefined) // it was done already; the status says so

function MoveDialog({ to, onClose }: { to: SyncSource; onClose: () => void }) {
  const [list, setList] = useState<SyncMoveChoice[] | null>(null)
  const [off, setOff] = useState<string[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const { busy, error, run } = useSubmit()
  useEffect(() => {
    let alive = true
    getClient()
      .syncMoveChoices(to.id)
      .then((l) => alive && setList(l))
      .catch((e: unknown) => alive && setProblem(syncError(e)))
    return () => {
      alive = false
    }
  }, [to.id])
  const can = (list ?? []).filter((c) => !c.reason)
  const chosen = can.filter((c) => !off.includes(c.network)).map((c) => c.network)
  const stays = (list ?? []).filter((c) => c.reason)
  return (
    <Modal
      label="Move your accounts"
      title={`Move your accounts to ${to.name}?`}
      onClose={onClose}
      onSubmit={() =>
        void run(async () => {
          if (chosen.length === 0) return
          useStore.getState().flushHeld() // a message that waits for Undo still goes out from here
          await getClient().syncStartMove(to.id, chosen)
          onClose()
        })
      }
      busy={busy}
      error={error ?? problem}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={busy || chosen.length === 0}>
            Move
          </button>
        </>
      }
    >
      {!list && !problem && <p className="dlg-note">Looking at what can be moved…</p>}
      {list && can.length === 0 && <p>There is nothing on this computer that can be moved.</p>}
      {can.length > 0 && (
        <div className="move-list">
          {can.map((c) => (
            <label key={c.network}>
              <input
                type="checkbox"
                checked={!off.includes(c.network)}
                onChange={(e) =>
                  setOff((o) =>
                    e.target.checked ? o.filter((n) => n !== c.network) : [...o, c.network],
                  )
                }
              />
              <NetworkBadge id={c.network} size={18} />
              <span>
                <b>{nameOf(c.network)}</b> {c.accounts.join(', ')}
              </span>
            </label>
          ))}
        </div>
      )}
      {stays.map((c) => (
        <p className="dlg-note" key={c.network}>
          {c.reason === 'taken'
            ? `${nameOf(c.network)} is connected there already. Remove it there first if you want to move this one.`
            : c.network === 'signal'
              ? 'Signal does not move along and stays on this computer. You can also connect it there, if that Atrium offers it.'
              : `${nameOf(c.network)} does not work there and stays on this computer. Its chats show beside the others.`}
        </p>
      ))}
      {can.length > 0 && (
        <ul className="cloud-terms">
          <li>
            <b>
              Your sign-ins, messages and files are sent encrypted, but are kept on that server
              where whoever runs it can read them.
            </b>
          </li>
          <li>
            A network can sign you out, because you suddenly connect from somewhere else. Then
            connect it again there.
          </li>
          <li>
            The accounts are off while they move. That can take minutes, or longer with many chats.
          </li>
          <li>
            The accounts stop on this computer. The chats of until now stay here, and mail stays
            here too.
          </li>
        </ul>
      )}
    </Modal>
  )
}

function TakeBackDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const { busy, error, run } = useSubmit()
  return (
    <Modal
      label="Use them here again"
      title="Use these accounts on this computer again?"
      onClose={onClose}
      onSubmit={() =>
        void run(async () => {
          await getClient().syncStopMove()
          onClose()
        })
      }
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Keep waiting
          </button>
          <button className="btn danger" type="submit" disabled={busy}>
            Use them here
          </button>
        </>
      }
    >
      <p>
        {`Only do this when ${name} is gone for good. If it did get the accounts and comes back, the networks see the same sign-in twice and sign you out.`}
      </p>
    </Modal>
  )
}
