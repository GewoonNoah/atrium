import { useState } from 'react'
import type { Chat } from '@/api/types'
import { displayName } from '@/lib/files'
import type { MailShare } from '@/lib/share'
import { closeDialog, Modal, useAction } from '../dialogs/kit'
import { ChatPicker } from '../dialogs/Pickers'
import { putInChat } from './share'

const SHOWN = 3
const NONE = new Set<string>()

/** One click on a chat opens it with something of a mail or of another program; nothing is sent. */
export function ShareDialog({ share }: { share: MailShare }) {
  const [text, setText] = useState('text' in share ? share.text : '')
  const { busy, error, run } = useAction()
  const files = 'files' in share ? share.files : 'file' in share ? [share.file] : []
  const hasFiles = files.length > 0
  const empty = !hasFiles && !text.trim()
  const go = (chat: Chat): void =>
    void run(() => putInChat('file' in share ? share : { ...share, text }, chat))
  return (
    <Modal
      label="Send to a chat"
      title="Send to a chat"
      sub="The chat opens with this in the message field. You send it yourself."
      width={480}
      fill
      onClose={closeDialog}
      busy={busy}
      error={error}
      foot={
        <button type="button" className="btn" onClick={closeDialog}>
          Cancel
        </button>
      }
    >
      {hasFiles && (
        <blockquote className="dlg-quote tight">
          {files.slice(0, SHOWN).map((f, i) => (
            <b key={i}>
              <bdi>{displayName(f.name) || 'File'}</bdi>
            </b>
          ))}
          {files.length > SHOWN && <span>{`and ${files.length - SHOWN} more`}</span>}
        </blockquote>
      )}
      {(!hasFiles || ('text' in share && share.text)) && (
        <textarea
          className="input mail-share-text scroll"
          aria-label="Text"
          value={text}
          rows={6}
          dir="auto"
          onChange={(e) => setText(e.target.value)}
        />
      )}
      <ChatPicker
        selected={NONE}
        onToggle={go}
        limit={1}
        fits={(c) => !c.read_only && (!hasFiles || c.capabilities.attachments)}
        disabled={busy || empty}
      />
    </Modal>
  )
}
