import { Tick } from '@/components/Tick'
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { ChatRule, ChatRuleLog } from '@/api/types'
import { useNow } from '@/hooks/useNow'
import { emptyChatRule, thenLines, whenLines } from '@/lib/chatRules'
import { formatRelative } from '@/lib/time'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { Group, Problem } from './kit'
import { LabelSettings } from './LabelSettings'

const LOG_SHOWN = 15

/** Settings page "Labels and rules": what you sort yourself, and what sorts itself. */
export function RuleSettings() {
  return (
    <>
      <LabelSettings />
      <Rules />
    </>
  )
}

function Rules() {
  const version = useStore((s) => s.rulesVersion)
  const [rules, setRules] = useState<ChatRule[] | null>(null)
  const [log, setLog] = useState<ChatRuleLog[]>([])
  const [all, setAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { openDialog } = useStore.getState()

  const load = useCallback(async (): Promise<void> => {
    const client = getClient()
    const [list, lines] = await Promise.all([client.rules(), client.ruleLog()])
    setRules(list)
    setLog(lines)
  }, [])
  useEffect(() => {
    load().catch((e: unknown) => setError(errorMessage(e)))
  }, [load, version])

  /** Shows the change at once and reads the truth again when it did not work. */
  const change = (next: ChatRule[], work: Promise<unknown>): void => {
    setRules(next)
    setError(null)
    work.catch((e: unknown) => {
      setError(errorMessage(e))
      void load().catch(() => undefined)
    })
  }

  if (!rules)
    return error ? (
      <Problem text={error} />
    ) : (
      <span className="spinner" role="status" aria-label="Loading" />
    )

  const move = (at: number, by: 1 | -1): void => {
    const next = [...rules]
    const [rule] = next.splice(at, 1)
    if (!rule) return
    next.splice(at + by, 0, rule)
    change(next, getClient().orderRules(next.map((r) => r.id)))
  }
  return (
    <>
      <Group
        title="Rules"
        hint="What Atrium does with new messages by itself, from top to bottom. Only here: nobody else notices, and nothing is sent or deleted."
      >
        {rules.length === 0 && (
          <div className="srow stacked">
            <div className="srow-text">
              <b>No rules yet</b>
              <span>
                A rule can label messages about invoices, archive a web shop, or keep a busy group
                quiet.
              </span>
            </div>
          </div>
        )}
        {rules.map((r, i) => (
          <RuleRow
            key={r.id}
            rule={r}
            first={i === 0}
            last={i === rules.length - 1}
            onMove={(by) => move(i, by)}
            onSwitch={(enabled) =>
              change(
                rules.map((o) => (o.id === r.id ? { ...o, enabled } : o)),
                getClient().saveRule({ ...r, enabled }),
              )
            }
          />
        ))}
        <div className="srow srow-foot">
          <button
            type="button"
            className="btn"
            id="s-new-rule"
            onClick={() => openDialog({ type: 'chat-rule', rule: emptyChatRule() })}
          >
            <Plus size={15} aria-hidden="true" /> New rule
          </button>
        </div>
      </Group>
      {error && <Problem text={error} />}
      {log.length > 0 && (
        <Group
          fold
          title="What they did"
          hint="When you undo something, that rule leaves the chat alone until you change the rule."
        >
          {log.slice(0, all ? undefined : LOG_SHOWN).map((l) => (
            <LogRow key={l.n} line={l} onError={setError} />
          ))}
          {!all && log.length > LOG_SHOWN && (
            <div className="srow srow-foot">
              <button type="button" className="btn" onClick={() => setAll(true)}>
                Show all
              </button>
            </div>
          )}
        </Group>
      )}
    </>
  )
}

function RuleRow({
  rule: r,
  first,
  last,
  onMove,
  onSwitch,
}: {
  rule: ChatRule
  first: boolean
  last: boolean
  onMove: (by: 1 | -1) => void
  onSwitch: (on: boolean) => void
}) {
  const networks = useStore((s) => s.networks)
  const labels = useStore((s) => s.labels)
  const { openDialog } = useStore.getState()
  return (
    <div className="srow account chat-rule">
      <label className="toggle">
        <input
          type="checkbox"
          role="switch"
          aria-label={`Use the rule ${r.name}`}
          checked={r.enabled}
          onChange={(e) => onSwitch(e.target.checked)}
        />
        <Tick />
      </label>
      <div className="srow-text">
        <b className="truncate">{r.name}</b>
        <span>{whenLines(r.when, networks).join(' · ')}</span>
        <span>→ {thenLines(r.then, labels, r.stop).join(' · ')}</span>
      </div>
      <div className="srow-actions">
        <button
          type="button"
          className="icon-btn"
          aria-label={`Move ${r.name} up`}
          disabled={first}
          onClick={() => onMove(-1)}
        >
          <ArrowUp size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={`Move ${r.name} down`}
          disabled={last}
          onClick={() => onMove(1)}
        >
          <ArrowDown size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={`Change ${r.name}`}
          onClick={() => openDialog({ type: 'chat-rule', rule: r })}
        >
          <Pencil size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={`Remove ${r.name}`}
          onClick={() =>
            openDialog({
              type: 'confirm',
              title: `Remove the rule ${r.name}?`,
              text: 'New messages are left alone from now on. What the rule did before stays as it is.',
              action: 'Remove',
              danger: true,
              run: () => getClient().removeRule(r.id),
            })
          }
        >
          <Trash2 size={16} />
        </button>
      </div>
    </div>
  )
}

function LogRow({ line: l, onError }: { line: ChatRuleLog; onError: (e: string | null) => void }) {
  const labels = useStore((s) => s.labels)
  const now = useNow()
  const [busy, setBusy] = useState(false)
  const undo = (): void => {
    setBusy(true)
    getClient()
      .undoRule(l.n)
      .then(
        () => onError(null),
        (e: unknown) => onError(errorMessage(e)),
      )
      .finally(() => setBusy(false))
  }
  return (
    <div className="srow account">
      <button
        type="button"
        className="srow-text rule-log-chat"
        onClick={() => useStore.getState().openChat(l.chat_id)}
      >
        <b className="truncate">{l.chat_title || 'Unnamed chat'}</b>
        <span>
          {[l.rule_name, ...thenLines(l.did, labels), formatRelative(l.at, now)].join(' · ')}
          {l.undone && ' · Undone'}
        </span>
      </button>
      {!l.undone && (
        <div className="srow-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label={`Undo what ${l.rule_name} did`}
            title="Undo"
            disabled={busy}
            onClick={undo}
          >
            <Undo2 size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
