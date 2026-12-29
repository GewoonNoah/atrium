import { AppWindow, Download, X } from 'lucide-react'
import { useEffect } from 'react'
import { bridgeError } from '@/lib/ai'
import { displayName } from '@/lib/files'
import { formatFileSize } from '@/lib/time'
import { useStore } from '@/store'
import type { DialogState } from '@/store/types'
import { closeDialog } from '../dialogs/kit'
import { fileType } from '../thread-parts/fileType'
import { DocumentStage } from '../viewer/FileStage'
import { trapTab, useViewerFocus } from '../viewer/focus'

/** A document of a mail, over the whole window like the files of a chat (Viewer.tsx). */
export function MailDocument({ file }: { file: Extract<DialogState, { type: 'mail-document' }> }) {
  const ref = useViewerFocus()
  const name = displayName(file.name)
  const facts = [
    fileType({ name: file.name, mime: '' })?.label,
    file.size ? formatFileSize(file.size) : '',
  ]

  useEffect(() => window.atrium?.onLeaveFile?.(closeDialog), [])

  const openWindow = (): void =>
    void window.atrium
      ?.openFile({ url: file.url, name: file.name })
      .then(closeDialog)
      .catch((e: unknown) =>
        useStore
          .getState()
          .showToast(bridgeError(e, 'Could not open this file'), { tone: 'error' }),
      )

  return (
    <div
      ref={ref}
      className="lightbox reading"
      role="dialog"
      aria-modal="true"
      aria-label={name}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Tab') return trapTab(e, ref.current)
        if (e.key !== 's' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
        e.preventDefault()
        file.save()
      }}
    >
      <header className="lightbox-bar">
        <div className="lightbox-who">
          <b className="truncate">
            <bdi>{name}</bdi>
          </b>
          <span className="truncate">{facts.filter(Boolean).join(' · ')}</span>
        </div>
        <div className="lightbox-tools">
          {window.atrium && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Open in a window"
              title="Open in a window"
              onClick={openWindow}
            >
              <AppWindow size={18} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label="Download"
            title="Download"
            onClick={file.save}
          >
            <Download size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            title="Close"
            onClick={closeDialog}
          >
            <X size={18} />
          </button>
        </div>
      </header>
      <DocumentStage
        url={file.url}
        name={file.name}
        load={file.load}
        onSave={file.save}
        onWindow={window.atrium && openWindow}
      />
    </div>
  )
}
