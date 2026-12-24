import { useEffect, useMemo, useState } from 'react'
import type { T3Thread } from '@shared/ipc'
import type { Message } from '@/api/types'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import { mergeTimeline } from '@/store/selectors'
import { Segmented } from '../settings-parts/kit'
import { openInT3, t3FilesOf } from '../t3Actions'
import { Buttons, Modal, useAction, useConversationByKey } from './kit'

const NEW = ''

/** Puts messages in the message box of a T3 Code thread. The person reads and sends it there. */
export function T3Dialog({ chatKey, message }: { chatKey: string; message?: Message }) {
  const conversation = useConversationByKey(chatKey)
  const lists = useStore((s) => s.messages)
  const [ask, setAsk] = useState('')
  const [count, setCount] = useState(message ? 1 : 20)
  const [threads, setThreads] = useState<T3Thread[] | null>(null)
  const [target, setTarget] = useState(NEW)
  const { busy, error, run } = useAction()
  const close = (): void => useStore.getState().closeDialog()

  useEffect(() => {
    let alive = true
    const found = window.atrium?.t3Threads?.() ?? Promise.resolve([])
    found
      .catch(() => [])
      .then((list) => {
        if (!alive) return
        setThreads(list ?? [])
        setTarget(list?.[0]?.id ?? NEW)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (conversation && conversation.chatIds.every((id) => !lists[id])) {
      void useStore.getState().loadTimeline(chatKey)
    }
  }, [chatKey, conversation, lists])

  // A message far back, after a jump, is only in the old messages.
  const past = useStore((s) => s.past)
  const messages = useMemo(() => {
    const old = message && past?.messages.some((m) => m.id === message.id) ? past.messages : null
    const all = (old ?? mergeTimeline((conversation?.chatIds ?? []).map((id) => lists[id]))).filter(
      (m) =>
        !m.deleted &&
        (m.id === message?.id || (m.kind !== 'system' && m.kind !== 'notice' && !m.call)) &&
        (m.text || m.attachments.length > 0),
    )
    if (!message) return all.slice(-count)
    const end = all.findIndex((m) => m.id === message.id)
    return end < 0 ? [message] : all.slice(Math.max(0, end + 1 - count), end + 1)
  }, [conversation, lists, message, count, past])

  const files = t3FilesOf(messages)

  const go = (): void => {
    if (messages.length === 0) return
    void run(async () => {
      await openInT3({
        chat: conversation?.title || message?.sender.name || '',
        messages,
        ask,
        thread: threads?.find((x) => x.id === target) ?? null,
      })
      close()
    })
  }

  const options = message
    ? [
        { value: 1, label: 'This message' },
        { value: 5, label: 'With 4 before it' },
        { value: 20, label: 'With 19 before it' },
      ]
    : [5, 20, 50].map((n) => ({ value: n, label: `Last ${n}` }))

  return (
    <Modal
      label="Send to T3 Code"
      title="Send to T3 Code"
      sub="The text goes in the message box there. You read it and send it yourself."
      width={500}
      onClose={close}
      onSubmit={go}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={close}
          label="Open in T3 Code"
          busy={busy}
          disabled={threads === null || messages.length === 0}
          extra={
            files.length > 0
              ? files.length === 1
                ? 'With 1 file'
                : `With ${files.length} files`
              : undefined
          }
        />
      }
    >
      <label className="dlg-field">
        <span className="dlg-label">What should it do?</span>
        <textarea
          className="input dlg-textarea"
          rows={2}
          autoFocus
          maxLength={2000}
          value={ask}
          placeholder="For example: fix this and make a pull request"
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }}
        />
      </label>
      <div className="dlg-options">
        <span className="dlg-label">Messages</span>
        <Segmented label="Messages" value={count} options={options} onChange={setCount} />
      </div>
      <div className="dlg-options">
        <span className="dlg-label">Conversation in T3 Code</span>
        <div role="radiogroup" aria-label="Conversation in T3 Code">
          <div className="t3-threads scroll">
            {(threads ?? []).map((x, i) => (
              <ThreadOption
                key={x.id}
                checked={target === x.id}
                title={x.title || 'Untitled'}
                detail={i === 0 ? `${x.project} · ${t('last opened')}` : x.project}
                onPick={() => setTarget(x.id)}
              />
            ))}
          </div>
          <ThreadOption
            checked={target === NEW}
            title="New thread"
            detail=""
            onPick={() => setTarget(NEW)}
          />
        </div>
      </div>
    </Modal>
  )
}

interface OptionProps {
  checked: boolean
  title: string
  detail: string
  onPick: () => void
}

function ThreadOption({ checked, title, detail, onPick }: OptionProps) {
  return (
    <label className="t3-thread">
      <input type="radio" name="t3-thread" checked={checked} onChange={onPick} />
      <span className="truncate">{title}</span>
      {detail && <span className="t3-project truncate">{detail}</span>}
    </label>
  )
}
