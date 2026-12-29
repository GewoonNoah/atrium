import { Camera, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Chat } from '@/api/types'
import { Popover } from '@/components/Popover'
import { bridgeError } from '@/lib/ai'
import { useStore } from '@/store'

const MAX_BYTES = 8 * 1024 * 1024

/** Why this file cannot be a group photo, or null when it can. */
export function photoProblem(file: File): string | null {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type))
    return 'Choose a PNG, JPEG, GIF or WebP photo.'
  if (file.size > MAX_BYTES) return 'The photo is larger than 8 MB.'
  return null
}

/** Change or remove the photo of a group: a small button on the photo in the details panel. */
export function GroupPhoto({ chat, hasPhoto }: { chat: Chat; hasPhoto: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const apply = async (job: Promise<Chat>, done: string): Promise<void> => {
    const { adoptChats, showToast } = useStore.getState()
    setBusy(true)
    try {
      adoptChats([await job])
      showToast(done, { tone: 'done' })
    } catch (e) {
      showToast(bridgeError(e, 'Could not change the group photo'), { tone: 'error' })
    }
    setBusy(false)
  }

  const pick = (file: File | undefined): void => {
    if (!file) return
    const problem = photoProblem(file)
    if (problem) {
      useStore.getState().showToast(problem, { tone: 'error' })
      return
    }
    void apply(getClient().setChatAvatar(chat.id, file), 'Group photo changed')
  }

  return (
    <div className="group-photo">
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(e) => {
          pick(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {hasPhoto ? (
        <Popover
          label="Group photo"
          trigger={(p) => (
            <button
              type="button"
              className="photo-edit"
              aria-label="Change photo"
              title="Change photo"
              disabled={busy}
              {...p}
            >
              <Camera size={14} aria-hidden="true" />
            </button>
          )}
        >
          {(close) => (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  close()
                  input.current?.click()
                }}
              >
                <Camera size={15} aria-hidden="true" /> Change photo
              </button>
              <button
                type="button"
                className="menu-item danger"
                onClick={() => {
                  close()
                  useStore.getState().openDialog({
                    type: 'confirm',
                    title: 'Remove the group photo?',
                    text: 'It goes away for everyone in the group.',
                    action: 'Remove photo',
                    danger: true,
                    run: () =>
                      void apply(getClient().removeChatAvatar(chat.id), 'Group photo removed'),
                  })
                }}
              >
                <Trash2 size={15} aria-hidden="true" /> Remove photo…
              </button>
            </>
          )}
        </Popover>
      ) : (
        <button
          type="button"
          className="photo-edit"
          aria-label="Add photo"
          title="Add photo"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Camera size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
