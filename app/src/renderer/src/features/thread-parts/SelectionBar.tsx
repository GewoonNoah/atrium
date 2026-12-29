import { Copy, Download, Forward, Trash2, X } from 'lucide-react'
import { useEffect } from 'react'
import type { Message } from '@/api/types'
import { formatClock } from '@/lib/time'
import { gist } from '@/lib/moments'
import { useStore } from '@/store'
import { saveAttachments } from './save'

/** In place of the message field while messages are ticked: what to do with all of them. */
export function SelectionBar({ messages }: { messages: Message[] }) {
  const selection = useStore((s) => s.selection)
  const chats = useStore((s) => s.chats)
  const { setSelection, openDialog, showToast, deleteMessage } = useStore.getState()
  const open = selection !== null

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      // A dialog above this one has its own Escape.
      if (event.key !== 'Escape' || useStore.getState().dialog) return
      event.preventDefault()
      event.stopPropagation()
      setSelection(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, setSelection])

  if (!selection) return null
  const chosen = new Set(selection)
  const list = messages.filter((m) => chosen.has(m.id) && !m.deleted)
  const files = list.flatMap((m) => m.attachments.filter((a) => !a.state))
  const forwardable = list.filter((m) => !m.poll)
  const deletable =
    list.length > 0 && list.every((m) => m.sender.is_me && chats[m.chat_id]?.capabilities.delete)
  const done = (): void => setSelection(null)

  const copy = (): void => {
    const people = new Set(list.map((m) => m.sender.id))
    const text = list
      .map((m) =>
        people.size > 1
          ? `[${formatClock(m.timestamp)}] ${m.sender.name}: ${gist(m)}`
          : m.text || gist(m),
      )
      .join('\n')
    navigator.clipboard.writeText(text).then(
      () => {
        showToast('Copied', { tone: 'done' })
        done()
      },
      () => showToast('Could not copy', { tone: 'error' }),
    )
  }

  return (
    <div className="selection-bar" role="toolbar" aria-label="Selected messages">
      <b role="status">{`${list.length} selected`}</b>
      <button type="button" className="btn" disabled={list.length === 0} onClick={copy}>
        <Copy size={15} aria-hidden="true" /> Copy
      </button>
      <button
        type="button"
        className="btn"
        disabled={forwardable.length === 0}
        onClick={() => {
          done()
          openDialog({ type: 'forward', message: forwardable[0]!, more: forwardable.slice(1) })
        }}
      >
        <Forward size={15} aria-hidden="true" /> Forward
      </button>
      {files.length > 0 && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            done()
            void saveAttachments(files)
          }}
        >
          <Download size={15} aria-hidden="true" /> Save files
        </button>
      )}
      {deletable && (
        <button
          type="button"
          className="btn"
          onClick={() =>
            openDialog({
              type: 'confirm',
              title: `Delete ${list.length} messages?`,
              text: 'They are removed for everyone in this chat. You can still read them yourself.',
              action: 'Delete',
              danger: true,
              run: async () => {
                for (const m of list) await deleteMessage(m)
                done()
              },
            })
          }
        >
          <Trash2 size={15} aria-hidden="true" /> Delete
        </button>
      )}
      <button type="button" className="icon-btn" aria-label="Stop selecting" onClick={done}>
        <X size={18} />
      </button>
    </div>
  )
}
