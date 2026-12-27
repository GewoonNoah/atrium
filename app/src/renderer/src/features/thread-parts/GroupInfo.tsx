import { Link, Pencil } from 'lucide-react'
import { useState } from 'react'
import { getClient } from '@/api/session'
import type { Chat } from '@/api/types'
import { bridgeError } from '@/lib/ai'
import { plainText } from '@/lib/richtext'
import { useStore } from '@/store'
import { copyText } from '../messageActions'

/** From this length the description starts folded. */
const LONG = 240

/** The description of a group in the details panel, with a way to change it. */
export function GroupTopic({ chat }: { chat: Chat }) {
  const [open, setOpen] = useState(false)
  const text = chat.topic ?? ''
  const may = !!chat.capabilities.set_topic
  if (!text && !may) return null
  const edit = (): void => useStore.getState().openDialog({ type: 'topic', chatId: chat.id })
  const long = text.length > LONG || text.split('\n').length > 5
  return (
    <section>
      <div className="section-head">
        <h3 className="section-label">Description</h3>
        {may && (
          <button className="link-btn" onClick={edit}>
            <Pencil size={13} aria-hidden="true" /> {text ? 'Edit' : 'Add'}
          </button>
        )}
      </div>
      {text && (
        <p className={long && !open ? 'group-topic folded' : 'group-topic'} dir="auto">
          {plainText(text)}
        </p>
      )}
      {long && (
        <button className="link-btn panel-merge" onClick={() => setOpen((o) => !o)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </section>
  )
}

/** Copies the link to join a group, or replaces it. */
export function GroupLink({ chat }: { chat: Chat }) {
  const [busy, setBusy] = useState(false)
  const ask = async (reset: boolean): Promise<void> => {
    setBusy(true)
    try {
      copyText((await getClient().inviteLink(chat.id, reset)).link)
    } catch (e) {
      useStore
        .getState()
        .showToast(bridgeError(e, 'Could not get the invite link'), { tone: 'error' })
    }
    setBusy(false)
  }
  const reset = (): void =>
    useStore.getState().openDialog({
      type: 'confirm',
      title: 'Make a new invite link?',
      text: 'The old link stops working for everyone who still has it. The new one is copied.',
      action: 'Make new link',
      danger: true,
      run: () => ask(true),
    })
  return (
    <div className="group-link">
      <button className="link-btn" disabled={busy} onClick={() => void ask(false)}>
        <Link size={13} aria-hidden="true" /> Copy invite link
      </button>
      <button className="link-btn" disabled={busy} onClick={reset}>
        New link
      </button>
      {chat.capabilities.join_requests && (
        <button
          className="link-btn"
          onClick={() => useStore.getState().openDialog({ type: 'join-requests', chatId: chat.id })}
        >
          Requests to join
        </button>
      )}
    </div>
  )
}
