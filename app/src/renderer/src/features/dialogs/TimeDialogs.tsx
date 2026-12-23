import { useState } from 'react'
import { getClient } from '@/api/session'
import type { Message } from '@/api/types'
import { newTxnId } from '@/lib/id'
import { td } from '@/lib/i18n'
import { useStore } from '@/store'
import { useConversationByKey, Buttons, Empty, Modal, clip, closeDialog, useAction } from './kit'
import { WhenPicker, describeWhen } from './When'

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  children: string
}) {
  return (
    <label className="dlg-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  )
}

export function SnoozeDialog({ chatKey }: { chatKey: string }) {
  const title = useConversationByKey(chatKey)?.title
  const [at, setAt] = useState<number | null>(null)
  const go = (when: number): void => useStore.getState().snooze(when, chatKey)
  return (
    <Modal
      label="Remind me later"
      title={`Remind me about ${title ?? 'this chat'}`}
      sub="The chat leaves your inbox and comes back at that time."
      width={380}
      onClose={closeDialog}
      onSubmit={() => at && at > Date.now() && go(at)}
      foot={<Buttons onClose={closeDialog} label="Remind me" disabled={!at} />}
    >
      <WhenPicker value={at} onChange={setAt} onCommit={go} />
    </Modal>
  )
}

function MessageQuote({ message }: { message: Pick<Message, 'sender' | 'text' | 'attachments'> }) {
  const text = message.text || (message.attachments.length > 0 ? 'Attachment' : '')
  return (
    <blockquote className="dlg-quote">
      <b>{message.sender.is_me ? 'You' : message.sender.name}</b>
      <span>{clip(text, 180) || 'No text'}</span>
    </blockquote>
  )
}

export function RemindDialog({ message }: { message: Message }) {
  const existing = useStore((s) =>
    Object.values(s.reminders).find((r) => r.message_id === message.id),
  )
  const [at, setAt] = useState<number | null>(existing?.at ?? null)
  const [ifNoReply, setIfNoReply] = useState(existing?.if_no_reply ?? false)
  const [note, setNote] = useState(existing?.note ?? '')
  const { busy, error, run } = useAction()

  const save = (): void => {
    if (!at || at <= Date.now()) return
    void run(async () => {
      const id = existing?.id ?? newTxnId()
      const saved = await getClient().saveReminder(id, {
        chat_id: message.chat_id,
        message_id: message.id,
        note: note.trim() || undefined,
        at,
        if_no_reply: ifNoReply,
      })
      const { showToast } = useStore.getState()
      useStore.setState((s) => ({ reminders: { ...s.reminders, [saved.id]: saved } }))
      closeDialog()
      showToast(`Reminder set. ${describeWhen(saved.at, Date.now())}`)
    }, 'Could not set the reminder. Try again.')
  }

  return (
    <Modal
      label="Remind me about this message"
      title="Remind me about this message"
      sub="Atrium brings the chat back to the top at that time."
      width={420}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label={existing ? 'Update reminder' : 'Set reminder'}
          busy={busy}
          busyLabel="Saving…"
          disabled={!at}
        />
      }
    >
      <MessageQuote message={message} />
      <WhenPicker value={at} onChange={setAt} autoFocusText={false} />
      <Check checked={ifNoReply} onChange={setIfNoReply}>
        Only if nobody replies first
      </Check>
      <label className="when-field">
        <span>Note (optional)</span>
        <input
          className="input"
          value={note}
          maxLength={500}
          placeholder="What should you do?"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
    </Modal>
  )
}

export function ScheduleDialog({
  chatId,
  text,
  mentions,
  onDone,
}: {
  chatId: string
  text: string
  mentions: { person_id: string; name: string }[]
  onDone: () => void
}) {
  const chat = useStore((s) => s.chats[chatId])
  const [at, setAt] = useState<number | null>(null)
  const [cancelOnReply, setCancelOnReply] = useState(false)
  const { busy, error, run } = useAction()

  const save = (): void => {
    if (!at || at <= Date.now()) return
    void run(async () => {
      const saved = await getClient().schedule(chatId, {
        client_txn_id: newTxnId(),
        text,
        mentions: mentions.length > 0 ? mentions : undefined,
        send_at: at,
        cancel_on_reply: cancelOnReply,
      })
      useStore.setState((s) => ({ scheduled: { ...s.scheduled, [saved.id]: saved } }))
      onDone()
      closeDialog()
      useStore.getState().showToast(`Scheduled. ${describeWhen(saved.send_at, Date.now())}`)
    }, 'Could not schedule the message. Try again.')
  }

  return (
    <Modal
      label="Schedule message"
      title={`Send later${chat ? ` to ${chat.title}` : ''}`}
      sub="Atrium sends it at that time, as long as it is running."
      width={420}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label="Schedule"
          busy={busy}
          busyLabel="Scheduling…"
          disabled={!at}
        />
      }
    >
      <blockquote className="dlg-quote">
        <b>Your message</b>
        <span>{clip(text, 240)}</span>
      </blockquote>
      <WhenPicker value={at} onChange={setAt} />
      <Check checked={cancelOnReply} onChange={setCancelOnReply}>
        Only send if nobody replies first
      </Check>
    </Modal>
  )
}

export function RescheduleDialog({ id }: { id: string }) {
  const item = useStore((s) => s.scheduled[id])
  const chatTitle = useStore((s) => (item ? s.chats[item.chat_id]?.title : undefined))
  const [at, setAt] = useState<number | null>(item?.send_at ?? null)
  const [text, setText] = useState(item?.text ?? '')
  const [removing, setRemoving] = useState(false)
  const { busy, error, run } = useAction()

  if (!item) {
    return (
      <Modal
        label="Scheduled message"
        title="Scheduled message"
        width={380}
        onClose={closeDialog}
        foot={
          <button type="button" className="btn primary" onClick={closeDialog}>
            Close
          </button>
        }
      >
        <Empty>This message was already sent or removed.</Empty>
      </Modal>
    )
  }

  const changed = text.trim() !== item.text || at !== item.send_at
  const save = (): void => {
    if (!at || !text.trim() || !changed) return
    void run(async () => {
      const saved = await getClient().patchScheduled(item.id, {
        text: text.trim() !== item.text ? text.trim() : undefined,
        send_at: at !== item.send_at ? at : undefined,
      })
      useStore.setState((s) => ({ scheduled: { ...s.scheduled, [saved.id]: saved } }))
      closeDialog()
      useStore.getState().showToast(`Rescheduled. ${describeWhen(saved.send_at, Date.now())}`)
    }, 'Could not change the message. Try again.')
  }

  const sendNow = (): void =>
    void run(async () => {
      await getClient().sendScheduled(item.id)
      useStore.setState((s) => {
        const { [item.id]: _sent, ...rest } = s.scheduled
        return { scheduled: rest }
      })
      closeDialog()
      useStore.getState().showToast('Sent')
    }, 'Could not send the message. Try again.')

  const remove = (): void =>
    void run(async () => {
      await getClient().removeScheduled(item.id)
      useStore.setState((s) => {
        const { [item.id]: _gone, ...rest } = s.scheduled
        return { scheduled: rest }
      })
      closeDialog()
      useStore.getState().showToast('Scheduled message removed')
    }, 'Could not remove the message. Try again.')

  return (
    <Modal
      label="Change scheduled message"
      title={`Scheduled${chatTitle ? ` for ${chatTitle}` : ''}`}
      sub={item.error ? undefined : `Now set for ${describeWhen(item.send_at, Date.now())}.`}
      width={420}
      onClose={closeDialog}
      onSubmit={removing ? remove : save}
      busy={busy}
      error={error ?? (item.error ? `It could not be sent: ${td(item.error)}` : null)}
      foot={
        removing ? (
          <>
            <span className="dlg-extra">Remove this scheduled message?</span>
            <button
              type="button"
              className="btn"
              ref={(el) => el?.focus()}
              onClick={() => setRemoving(false)}
            >
              Keep it
            </button>
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Removing…' : 'Remove'}
            </button>
          </>
        ) : (
          <>
            <span className="dlg-extra">
              <button type="button" className="btn" disabled={busy} onClick={sendNow}>
                Send now
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setRemoving(true)}
              >
                Remove
              </button>
            </span>
            <button type="button" className="btn" onClick={closeDialog}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={busy || !at || !changed}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </>
        )
      }
    >
      <label className="when-field">
        <span>Message</span>
        <textarea
          className="input dlg-textarea"
          value={text}
          rows={3}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {item.cancel_on_reply && (
        <p className="dlg-note">Not sent if the other side replies first.</p>
      )}
      <WhenPicker value={at} onChange={setAt} autoFocusText={false} />
    </Modal>
  )
}
