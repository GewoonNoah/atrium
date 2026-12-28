import { Bookmark, Pencil, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import type { Edit, Message, Reminder } from '@/api/types'
import { formatClock, formatDayLabel } from '@/lib/time'
import { useNow } from '@/hooks/useNow'
import { patchPast } from '@/store/reducers'
import { useStore } from '@/store'
import { Empty, ErrorLine, Loading, Modal, clip, closeDialog, errorMessage, useAction } from './kit'
import { WhenPicker, describeWhen } from './When'

const closeOnly = (
  <button type="submit" className="btn primary">
    Done
  </button>
)

export function RemindersDialog() {
  const reminders = useStore((s) => s.reminders)
  const list = useMemo(() => Object.values(reminders).sort((a, b) => a.at - b.at), [reminders])
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  return (
    <Modal
      label="Reminders"
      title="Reminders"
      sub="Chats and messages that come back to you later."
      width={500}
      flush
      onClose={closeDialog}
      onSubmit={closeDialog}
      error={error}
      foot={closeOnly}
    >
      {list.length === 0 ? (
        <Empty>No reminders. Choose “Remind me” on a message to add one.</Empty>
      ) : (
        <ul className="dlg-list">
          {list.map((r) =>
            editing === r.id ? (
              <ReminderEditor
                key={r.id}
                reminder={r}
                onDone={() => setEditing(null)}
                onError={setError}
              />
            ) : (
              <ReminderRow
                key={r.id}
                reminder={r}
                onEdit={() => setEditing(r.id)}
                onError={setError}
              />
            ),
          )}
        </ul>
      )}
    </Modal>
  )
}

function ReminderRow({
  reminder,
  onEdit,
  onError,
}: {
  reminder: Reminder
  onEdit: () => void
  onError: (text: string | null) => void
}) {
  const now = useNow()
  const chatTitle = useStore((s) => s.chats[reminder.chat_id]?.title)
  const [busy, setBusy] = useState(false)
  const title = reminder.chat_title ?? chatTitle ?? 'Chat'
  const subject = reminder.note || reminder.text || (reminder.message_id ? 'A message' : 'The chat')

  const remove = async (): Promise<void> => {
    setBusy(true)
    onError(null)
    try {
      await getClient().removeReminder(reminder.id)
      useStore.setState((s) => {
        const { [reminder.id]: _gone, ...rest } = s.reminders
        return { reminders: rest }
      })
    } catch (e) {
      onError(errorMessage(e, 'Could not remove the reminder.'))
      setBusy(false)
    }
  }

  return (
    <li className="dlg-item">
      <button
        type="button"
        className="dlg-item-main"
        onClick={() => {
          closeDialog()
          void useStore.getState().openReminder(reminder)
        }}
      >
        <b className="truncate">{title}</b>
        <span className="dlg-clamp">{clip(subject, 160)}</span>
        <span className="dlg-meta">
          {describeWhen(reminder.at, now)}
          {reminder.if_no_reply && ' · only if nobody replies'}
        </span>
      </button>
      <button type="button" className="icon-btn" aria-label="Change reminder" onClick={onEdit}>
        <Pencil size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="Delete reminder"
        disabled={busy}
        onClick={() => void remove()}
      >
        <Trash2 size={16} />
      </button>
    </li>
  )
}

function ReminderEditor({
  reminder,
  onDone,
  onError,
}: {
  reminder: Reminder
  onDone: () => void
  onError: (text: string | null) => void
}) {
  const [at, setAt] = useState<number | null>(reminder.at)
  const [ifNoReply, setIfNoReply] = useState(reminder.if_no_reply)
  const [note, setNote] = useState(reminder.note ?? '')
  const { busy, run } = useAction()

  const save = (when = at): void => {
    if (!when || when <= Date.now()) return
    onError(null)
    void run(async () => {
      try {
        const saved = await getClient().saveReminder(reminder.id, {
          chat_id: reminder.chat_id,
          message_id: reminder.message_id,
          note: note.trim() || undefined,
          at: when,
          if_no_reply: ifNoReply,
        })
        useStore.setState((s) => ({ reminders: { ...s.reminders, [saved.id]: saved } }))
        onDone()
      } catch (e) {
        onError(errorMessage(e, 'Could not change the reminder.'))
      }
    })
  }

  return (
    <li className="dlg-item editing">
      <div className="dlg-edit">
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={ifNoReply}
            onChange={(e) => setIfNoReply(e.target.checked)}
          />
          <span>Only if nobody replies first</span>
        </label>
        <input
          className="input"
          aria-label="Note"
          value={note}
          maxLength={500}
          placeholder="Note (optional)"
          onChange={(e) => setNote(e.target.value)}
        />
        <WhenPicker value={at} onChange={setAt} onCommit={save} autoFocusText={false} />
        <div className="dlg-inline-actions">
          <button type="button" className="btn" onClick={onDone}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !at}
            onClick={() => save()}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </li>
  )
}

export function BookmarksDialog() {
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error'
    list: Message[]
    error?: string
  }>({ status: 'loading', list: [] })
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const chats = useStore((s) => s.chats)

  useEffect(() => {
    let live = true
    setState({ status: 'loading', list: [] })
    getClient()
      .bookmarks()
      .then((list) => live && setState({ status: 'ready', list }))
      .catch(
        (e: unknown) =>
          live &&
          setState({ status: 'error', list: [], error: errorMessage(e, 'Could not load.') }),
      )
    return () => {
      live = false
    }
  }, [attempt])

  const remove = async (message: Message): Promise<void> => {
    setError(null)
    try {
      const saved = await getClient().bookmark(message.id, false)
      useStore.setState((s) => ({
        messages: s.messages[saved.chat_id]
          ? {
              ...s.messages,
              [saved.chat_id]: (s.messages[saved.chat_id] ?? []).map((m) =>
                m.id === saved.id ? saved : m,
              ),
            }
          : s.messages,
        past: patchPast(s.past, [saved]),
      }))
      setState((s) => ({ ...s, list: s.list.filter((m) => m.id !== message.id) }))
    } catch (e) {
      setError(errorMessage(e, 'Could not remove the bookmark.'))
    }
  }

  const now = Date.now()
  return (
    <Modal
      label="Bookmarks"
      title="Bookmarks"
      sub="Messages you saved to find again."
      width={500}
      flush
      onClose={closeDialog}
      onSubmit={closeDialog}
      error={error}
      foot={closeOnly}
    >
      {state.status === 'loading' && <Loading />}
      {state.status === 'error' && (
        <div className="dlg-pad">
          <ErrorLine text={state.error ?? 'Could not load your bookmarks.'} />
          <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}
      {state.status === 'ready' && state.list.length === 0 && (
        <Empty>
          <Bookmark size={20} aria-hidden="true" />
          Nothing saved yet. Choose “Bookmark” on a message to keep it here.
        </Empty>
      )}
      {state.status === 'ready' && state.list.length > 0 && (
        <ul className="dlg-list">
          {state.list.map((m) => (
            <li key={m.id} className="dlg-item">
              <button
                type="button"
                className="dlg-item-main"
                onClick={() => {
                  closeDialog()
                  void useStore.getState().openMessage(m)
                }}
              >
                <b className="truncate">{m.chat_title ?? chats[m.chat_id]?.title ?? 'Chat'}</b>
                <span className="dlg-clamp">
                  <i>{m.sender.is_me ? 'You' : m.sender.name}: </i>
                  {clip(m.text || (m.attachments.length > 0 ? 'Attachment' : ''), 200)}
                </span>
                <span className="dlg-meta">
                  {formatDayLabel(m.timestamp, now)} at {formatClock(m.timestamp)}
                </span>
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Remove bookmark"
                onClick={() => void remove(m)}
              >
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

/** The versions of a message from before it was edited, as items of a list, newest first. */
export function EarlierVersions({ list }: { list: Edit[] }) {
  const now = Date.now()
  const earlier = [...list].sort((a, b) => b.replaced_at - a.replaced_at)
  return earlier.map((edit) => (
    <li key={edit.replaced_at}>
      <span className="dlg-meta">
        Until {formatDayLabel(edit.replaced_at, now)} at {formatClock(edit.replaced_at)}
      </span>
      <p>{edit.text || 'No text'}</p>
    </li>
  ))
}

export function EditsDialog({ message }: { message: Message }) {
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; list: Edit[] }>({
    status: 'loading',
    list: [],
  })
  const [attempt, setAttempt] = useState(0)
  const { error, setError } = useAction()

  useEffect(() => {
    let live = true
    setState({ status: 'loading', list: [] })
    getClient()
      .edits(message.id)
      .then((list) => live && setState({ status: 'ready', list }))
      .catch((e: unknown) => {
        if (!live) return
        setState({ status: 'error', list: [] })
        setError(errorMessage(e, 'Could not load the earlier versions.'))
      })
    return () => {
      live = false
    }
  }, [message.id, attempt, setError])

  const now = Date.now()
  return (
    <Modal
      label="Edit history"
      title="Edit history"
      sub={
        message.sender.is_me
          ? 'Your message, newest first.'
          : `Message from ${message.sender.name}, newest first.`
      }
      width={460}
      onClose={closeDialog}
      onSubmit={closeDialog}
      error={error}
      foot={
        <>
          {state.status === 'error' && (
            <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          )}
          {closeOnly}
        </>
      }
    >
      {state.status === 'loading' && <Loading />}
      {state.status === 'ready' && (
        <ol className="dlg-versions">
          <li className="current">
            <span className="dlg-meta">
              Now
              {message.edited_at
                ? ` · edited ${formatDayLabel(message.edited_at, now)} at ${formatClock(message.edited_at)}`
                : ''}
            </span>
            <p>{message.text || 'No text'}</p>
          </li>
          <EarlierVersions list={state.list} />
          {state.list.length === 0 && <li className="dlg-meta">No earlier versions were kept.</li>}
        </ol>
      )}
    </Modal>
  )
}
