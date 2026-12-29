import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type {
  ChatRule,
  ChatRuleThen,
  ChatRuleTrial,
  ChatRuleWhen,
  NetworkID,
  NewChatRule,
} from '@/api/types'
import { hasThen, hasWhen } from '@/lib/chatRules'
import { displayName } from '@/lib/files'
import { wordsOf } from '@/lib/mailRules'
import { networkInfo } from '@/lib/networks'
import { useStore } from '@/store'
import { Buttons, Modal, closeDialog, errorMessage, useAction } from './kit'

const TRY_MS = 250
const SHOWN = 3

type Words = 'from' | 'chat' | 'text'
const FIELDS: { key: Words; label: string; hint: string }[] = [
  { key: 'text', label: 'Text', hint: 'invoice, receipt' },
  { key: 'from', label: 'Sender', hint: 'Sanne' },
  { key: 'chat', label: 'Name of the chat', hint: 'football, web shop' },
]

/** What a rule would have hit, a moment after the last change. */
function useTrial(when: ChatRuleWhen): { trial: ChatRuleTrial | null; problem: string | null } {
  const [state, setState] = useState<{ trial: ChatRuleTrial | null; problem: string | null }>({
    trial: null,
    problem: null,
  })
  const key = JSON.stringify(when)
  const ready = hasWhen(when)
  useEffect(() => {
    if (!ready) return setState({ trial: null, problem: null })
    let live = true
    const timer = setTimeout(() => {
      getClient()
        // A rule has to do something before the core looks at it.
        .tryRule({ name: '', enabled: true, when: JSON.parse(key), then: { read: true } })
        .then(
          (trial) => live && setState({ trial, problem: null }),
          (e: unknown) => live && setState({ trial: null, problem: errorMessage(e) }),
        )
    }, TRY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key, ready])
  return state
}

export function ChatRuleDialog({ rule: start }: { rule: ChatRule | NewChatRule }) {
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const labels = useStore((s) => s.labels)
  const [rule, setRule] = useState(start)
  // As typed: a comma at the end must not disappear while someone writes the next word.
  const [words, setWords] = useState<Record<Words, string>>({
    from: start.when.from?.join(', ') ?? '',
    chat: start.when.chat?.join(', ') ?? '',
    text: start.when.text?.join(', ') ?? '',
  })
  const { busy, error, setError, run } = useAction()
  const { trial, problem } = useTrial(rule.when)
  const old = 'id' in start && !!start.id

  const used = useMemo(
    () => [
      ...new Set([
        ...Object.values(accounts).map((a) => a.network),
        ...(start.when.networks ?? []),
      ]),
    ],
    [accounts, start],
  )
  const labelList = useMemo(
    () => Object.values(labels).sort((a, b) => a.position - b.position),
    [labels],
  )

  const when = (patch: ChatRuleWhen): void => {
    setError(null)
    setRule((r) => ({ ...r, when: { ...r.when, ...patch } }))
  }
  const then = (patch: ChatRuleThen): void => {
    setError(null)
    setRule((r) => ({ ...r, then: { ...r.then, ...patch } }))
  }
  const save = (): void => {
    if (!hasWhen(rule.when)) return setError('Say which messages this is about')
    if (!hasThen(rule)) return setError('Say what should happen')
    void run(async () => {
      await getClient().saveRule(rule)
      closeDialog()
      useStore
        .getState()
        .showToast(old ? 'Rule saved' : 'Rule made. It works on new messages.', { tone: 'done' })
    })
  }
  const tick = (key: 'archive' | 'mute' | 'low_priority' | 'read', label: string) => (
    <label className="dlg-check">
      <input
        type="checkbox"
        checked={!!rule.then[key]}
        onChange={(e) => then({ [key]: e.target.checked || undefined })}
      />
      {label}
    </label>
  )

  return (
    <Modal
      label={old ? 'Change rule' : 'New rule'}
      title={old ? 'Change rule' : 'New rule'}
      sub="A rule works on each new message of somebody else. Only in Atrium: the network and the other side notice nothing."
      width={600}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label={old ? 'Save' : 'Make rule'}
          busy={busy}
          busyLabel="Saving…"
        />
      }
    >
      <div className="rule-grid">
        <label>
          <span>Name</span>
          <input
            className="input"
            value={rule.name}
            maxLength={60}
            placeholder="Such as Invoices"
            onChange={(e) => setRule((r) => ({ ...r, name: e.target.value }))}
          />
        </label>
      </div>
      <fieldset className="rule-part">
        <legend className="dlg-label">When all of this is so</legend>
        {FIELDS.map((f, i) => (
          <label key={f.key} className="rule-line">
            <span>{f.label}</span>
            <input
              className="input"
              data-autofocus={i === 0 ? '' : undefined}
              value={words[f.key]}
              placeholder={f.hint}
              spellCheck={false}
              onChange={(e) => {
                const list = wordsOf(e.target.value)
                setWords((w) => ({ ...w, [f.key]: e.target.value }))
                when({ [f.key]: list.length > 0 ? list : undefined })
              }}
            />
          </label>
        ))}
        <p className="dlg-meta">One of the words is enough. Put a comma between them.</p>
        {used.length > 1 && (
          <label className="rule-line">
            <span>Network</span>
            <select
              className="input select"
              value={rule.when.networks?.[0] ?? ''}
              onChange={(e) =>
                when({ networks: e.target.value ? [e.target.value as NetworkID] : undefined })
              }
            >
              <option value="">Every network</option>
              {used.map((n) => (
                <option key={n} value={n}>
                  {networkInfo(networks, n).name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="rule-line">
          <span>Kind of chat</span>
          <select
            className="input select"
            value={rule.when.kinds?.[0] ?? ''}
            onChange={(e) =>
              when({
                kinds: e.target.value ? ([e.target.value] as ChatRuleWhen['kinds']) : undefined,
              })
            }
          >
            <option value="">Does not matter</option>
            <option value="dm">Direct chats</option>
            <option value="group">Groups</option>
            <option value="channel">Channels</option>
          </select>
        </label>
        <label className="rule-line">
          <span>Files</span>
          <select
            className="input select"
            value={rule.when.has_files === undefined ? '' : rule.when.has_files ? 'yes' : 'no'}
            onChange={(e) =>
              when({ has_files: e.target.value === '' ? undefined : e.target.value === 'yes' })
            }
          >
            <option value="">Does not matter</option>
            <option value="yes">With files</option>
            <option value="no">Without files</option>
          </select>
        </label>
      </fieldset>
      <div className="rule-trial" role="status">
        {problem ? (
          problem
        ) : !hasWhen(rule.when) ? (
          'Fill in a word to see which of your last messages it would have hit.'
        ) : !trial ? (
          'Looking…'
        ) : (
          <>
            <b>
              {trial.hits === 0
                ? `None of your last ${trial.checked} messages`
                : trial.hits === 1
                  ? `1 of your last ${trial.checked} messages`
                  : `${trial.hits} of your last ${trial.checked} messages, in ${trial.chats} chats`}
            </b>
            {trial.messages.slice(0, SHOWN).map((m) => (
              <span key={m.id} className="truncate">
                {displayName(m.chat_title || m.sender.name)} · {m.text || 'A photo or file'}
              </span>
            ))}
          </>
        )}
      </div>
      <fieldset className="rule-part">
        <legend className="dlg-label">Do this</legend>
        <label className="rule-line">
          <span>Label</span>
          <select
            className="input select"
            value={rule.then.label ?? ''}
            onChange={(e) => then({ label: e.target.value || undefined })}
          >
            <option value="">No label</option>
            {labelList.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <label className="rule-line">
          <span>Notification</span>
          <select
            className="input select"
            value={rule.then.notify ?? ''}
            onChange={(e) =>
              then({ notify: (e.target.value || undefined) as ChatRuleThen['notify'] })
            }
          >
            <option value="">As the chat does</option>
            <option value="never">Never</option>
            <option value="always">Always, also when it is muted</option>
          </select>
        </label>
        {tick('archive', 'Archive the chat')}
        {tick('mute', 'Mute the chat')}
        {tick('low_priority', 'Move the chat to low priority')}
        {tick('read', 'Mark as read, without telling the sender')}
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={!!rule.stop}
            onChange={(e) => setRule((r) => ({ ...r, stop: e.target.checked || undefined }))}
          />
          Leave out the rules after this one
        </label>
      </fieldset>
    </Modal>
  )
}
