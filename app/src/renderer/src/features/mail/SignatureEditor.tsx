import { Suspense, lazy, useRef, type ClipboardEvent, type KeyboardEvent } from 'react'
import { useFileDrop } from '@/hooks/useFileDrop'
import { hasMod } from '@/lib/keys'
import { readPicture } from '@/lib/signaturePicture'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import type { RichHandle } from './RichText'

const RichText = lazy(() => import('./RichText'))

/** Changes a signature with its formatting, in the same editor as the text of a mail. */
export function SignatureEditor({
  html,
  label,
  busy,
  onError,
  onSave,
  onCancel,
}: {
  html: string
  label: string
  busy: boolean
  onError: (problem: string | null) => void
  onSave: (html: string) => void
  onCancel: () => void
}) {
  const editor = useRef<RichHandle | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const now = useRef({ html, changed: false })
  const add = async (files: File[]): Promise<void> => {
    try {
      onError(null)
      for (const file of files) editor.current?.insertPicture(await readPicture(file))
    } catch (e) {
      onError(errorMessage(e, 'This picture could not be read'))
    }
  }
  const dragging = useFileDrop(root, '.mail-sign-edit', (files) => void add(files))
  const save = (): void => {
    if (busy) return
    editor.current?.flush()
    onSave(now.current.html)
  }
  const cancel = (): void => {
    editor.current?.flush()
    if (!now.current.changed) return onCancel()
    useStore.getState().openDialog({
      type: 'confirm',
      title: 'Forget these changes?',
      text: 'The signature stays as it was.',
      action: 'Forget changes',
      run: onCancel,
    })
  }
  const onKeys = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter' || !hasMod(e)) return
    e.preventDefault()
    e.stopPropagation()
    save()
  }
  const onPaste = (e: ClipboardEvent): void => {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    // Word and Excel give a picture of the text as well.
    if (files.length === 0 || e.clipboardData.types.includes('text/html')) return
    e.preventDefault()
    e.stopPropagation()
    void add(files)
  }
  return (
    <>
      <div
        ref={root}
        className={`mail-rich-wrap mail-sign-edit${dragging ? ' dropping' : ''}`}
        onKeyDownCapture={onKeys}
        onPasteCapture={onPaste}
      >
        <Suspense fallback={<div className="mail-body" />}>
          <RichText
            html={html}
            handle={editor}
            label={label}
            paper
            onReady={(handle) => handle.focusStart()}
            onChange={(change) => {
              now.current = {
                html: change.html,
                changed: now.current.changed || !change.own,
              }
            }}
            onCaret={() => undefined}
            onPicture={() => picker.current?.click()}
          />
        </Suspense>
      </div>
      <p className="mail-page-note">
        Click a picture and drag a corner to make it smaller or larger, or use the buttons above.
      </p>
      <div className="mail-sign-picture">
        <button className="btn primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button className="btn" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
      <input
        ref={picker}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          void add([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    </>
  )
}
