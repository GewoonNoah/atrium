import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type { MailRule, MailRuleTrial, MailRuleWhen, NewMailRule } from '@/api/mail'
import { folderName, personName } from '@/lib/mail'
import { hasAction, hasCondition, wordsOf } from '@/lib/mailRules'
import { useStore } from '@/store'
import { Buttons, Modal, closeDialog, errorMessage, useAction } from '../dialogs/kit'

const TRY_MS = 250

type Words = 'from' | 'to' | 'subject' | 'text'
const FIELDS: { key: Words; label: string; hint: string }[] = [
  { key: 'from', label: 'Sender', hint: 'noor@example.com, shop' },
  { key: 'to', label: 'Sent to', hint: 'info@' },
  { key: 'subject', label: 'Subject', hint: 'invoice, receipt' },
  { key: 'text', label: 'Text', hint: 'order number' },
]

/** true, false or "does not matter" as the value of a select. */
const three = (v: boolean | undefined): string => (v === undefined ? '' : v ? 'yes' : 'no')
const fromThree = (v: string): boolean | undefined => (v === '' ? undefined : v === 'yes')

/** What a rule would hit now, a moment after the last change. */
function useTrial(rule: NewMailRule): { trial: MailRuleTrial | null; problem: string | null } {
  const [state, setState] = useState<{ trial: MailRuleTrial | null; problem: string | null }>({
    trial: null,
    problem: null,
  })
  // The name and what it does change nothing about what it hits.
  const key = JSON.stringify([rule.when, rule.mailbox_id])
  const ready = hasCondition(rule.when)
  useEffect(() => {
    if (!ready) return setState({ trial: null, problem: null })
    let live = true
    const timer = setTimeout(() => {
      const [when, mailbox_id] = JSON.parse(key) as [MailRuleWhen, string | undefined]
      getClient()
        // A rule has to do something before the core looks at it.
        .mail.tryRule({ name: '', enabled: true, when, mailbox_id, then: { read: true } })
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

export function RuleEditor({ rule: start }: { rule: MailRule | NewMailRule }) {
  const boxes = useStore((s) => s.mail.boxes)
  const imap = useMemo(() => boxes.filter((b) => b.kind === 'imap'), [boxes])
  const [rule, setRule] = useState(start)
  // As typed: a comma at the end must not disappear while someone writes the next word.
  const [words, setWords] = useState<Record<Words, string>>({
    from: start.when.from?.join(', ') ?? '',
    to: start.when.to?.join(', ') ?? '',
    subject: start.when.subject?.join(', ') ?? '',
    text: start.when.text?.join(', ') ?? '',
  })
  const { busy, error, setError, run } = useAction()
  const mailbox = rule.mailbox_id ?? ''
  const folders = useStore((s) => (mailbox ? s.mail.folders[mailbox] : undefined))
  useEffect(() => {
    if (mailbox) void useStore.getState().loadMailFolders(mailbox)
  }, [mailbox])
  const { trial, problem } = useTrial(rule)
  const old = 'id' in start && !!start.id

  const change = (patch: Partial<NewMailRule>): void => {
    setError(null)
    setRule((r) => ({ ...r, ...patch }))
  }
  const type = (key: Words, value: string): void => {
    setWords((w) => ({ ...w, [key]: value }))
    const list = wordsOf(value)
    change({ when: { ...rule.when, [key]: list.length > 0 ? list : undefined } })
  }
  const then = (patch: Partial<MailRule['then']>): void =>
    change({ then: { ...rule.then, ...patch } })
  const save = (): void => {
    if (!hasCondition(rule.when)) return setError('Say which mail this is about')
    if (!hasAction(rule)) return setError('Say what should happen with it')
    void run(async () => {
      const name = rule.name.trim() || words.from.trim() || words.subject.trim() || 'My rule'
      await getClient().mail.saveRule({ ...rule, name: name.slice(0, 60) })
      closeDialog()
      const { showToast, mail, openMailPage } = useStore.getState()
      showToast(
        old ? 'Rule saved' : 'Rule made. It works on new mail.',
        mail.page === 'rules' || old
          ? { tone: 'done' }
          : { tone: 'done', action: { label: 'See the rules', run: () => openMailPage('rules') } },
      )
    })
  }

  const target = rule.then.folder_id ? `f:${rule.then.folder_id}` : (rule.then.move ?? '')
  return (
    <Modal
      label={old ? 'Change rule' : 'New rule'}
      title={old ? 'Change rule' : 'New rule'}
      sub="A rule works on new mail in the inbox. You can undo everything it does."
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
            placeholder="Such as Receipts"
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        {(imap.length > 1 || mailbox) && (
          <label>
            <span>Mailbox</span>
            <select
              className="input select"
              value={mailbox}
              onChange={(e) =>
                change({
                  mailbox_id: e.target.value || undefined,
                  // A folder belongs to one mailbox.
                  then: { ...rule.then, folder_id: undefined },
                })
              }
            >
              <option value="">All mailboxes</option>
              {imap.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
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
              onChange={(e) => type(f.key, e.target.value)}
            />
          </label>
        ))}
        <p className="dlg-meta">One of the words is enough. Put a comma between them.</p>
        <label className="rule-line">
          <span>Files</span>
          <select
            className="input select"
            value={three(rule.when.has_files)}
            onChange={(e) =>
              change({ when: { ...rule.when, has_files: fromThree(e.target.value) } })
            }
          >
            <option value="">Does not matter</option>
            <option value="yes">With files</option>
            <option value="no">Without files</option>
          </select>
        </label>
        <label className="rule-line">
          <span>Newsletters</span>
          <select
            className="input select"
            value={three(rule.when.list)}
            onChange={(e) => change({ when: { ...rule.when, list: fromThree(e.target.value) } })}
          >
            <option value="">Does not matter</option>
            <option value="yes">Only newsletters</option>
            <option value="no">No newsletters</option>
          </select>
        </label>
      </fieldset>
      <Trial trial={trial} problem={problem} ready={hasCondition(rule.when)} />
      <fieldset className="rule-part">
        <legend className="dlg-label">Do this</legend>
        <label className="rule-line">
          <span>Move</span>
          <select
            className="input select"
            value={target}
            onChange={(e) => {
              const v = e.target.value
              then(
                v.startsWith('f:')
                  ? { folder_id: v.slice(2), move: undefined }
                  : { move: v as MailRule['then']['move'], folder_id: undefined },
              )
            }}
          >
            <option value="">Leave it in the inbox</option>
            <option value="archive">Archive</option>
            <option value="trash">Move to the trash</option>
            {folders
              ?.filter((f) => !f.role)
              .map((f) => (
                <option key={f.id} value={`f:${f.id}`}>
                  {folderName(f)}
                </option>
              ))}
          </select>
        </label>
        <label className="rule-line">
          <span>Notification</span>
          <select
            className="input select"
            value={rule.then.notify ?? ''}
            onChange={(e) => then({ notify: e.target.value as MailRule['then']['notify'] })}
          >
            <option value="">As the mailbox does</option>
            <option value="never">Never</option>
            <option value="always">Always</option>
          </select>
        </label>
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={!!rule.then.read}
            onChange={(e) => then({ read: e.target.checked })}
          />
          Mark as read
        </label>
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={!!rule.then.star}
            onChange={(e) => then({ star: e.target.checked })}
          />
          Add a star
        </label>
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={!!rule.stop}
            onChange={(e) => change({ stop: e.target.checked })}
          />
          Leave out the rules after this one
        </label>
      </fieldset>
    </Modal>
  )
}

const SHOWN = 3

function Trial({
  trial,
  problem,
  ready,
}: {
  trial: MailRuleTrial | null
  problem: string | null
  ready: boolean
}) {
  return (
    <div className="rule-trial" role="status">
      {problem ? (
        problem
      ) : !ready ? (
        'Fill in a word to see which mail in your inbox it would hit.'
      ) : !trial ? (
        'Looking…'
      ) : (
        <>
          <b>
            {trial.hits === 0
              ? 'This would hit no mail in the inbox now'
              : trial.hits === 1
                ? 'This would hit 1 mail in the inbox now'
                : `This would hit ${trial.hits} mails in the inbox now`}
          </b>
          {trial.messages.slice(0, SHOWN).map((m) => (
            <span key={m.id} className="truncate">
              {personName(m.from)} · {m.subject || 'No subject'}
            </span>
          ))}
          {trial.unknown > 0 && (
            <span>{`The text of ${trial.unknown} mails is not on this computer, so those were not checked.`}</span>
          )}
        </>
      )}
    </div>
  )
}
