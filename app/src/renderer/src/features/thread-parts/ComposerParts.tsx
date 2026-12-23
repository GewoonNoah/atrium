import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  File as FileIcon,
  Mic,
  Send,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Scheduled } from '@/api/types'
import { useNow } from '@/hooks/useNow'
import { formatFileSize } from '@/lib/time'
import { td } from '@/lib/i18n'
import { useStore } from '@/store'
import { omit } from '@/store/reducers'
import { Floating } from './Floating'
import { formatDuration, whenShort } from './format'
import { VoicePlayer } from './VoicePlayer'
import type { Recording } from '@/lib/recorder'

/** "1 message scheduled for tomorrow 09:00", opening a short list to send, move or remove. */
export function ScheduledStrip({ chatIds }: { chatIds: string[] }) {
  const all = useStore((s) => s.scheduled)
  const now = useNow()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const list = useMemo(
    () =>
      Object.values(all)
        .filter((s) => chatIds.includes(s.chat_id))
        .sort((a, b) => a.send_at - b.send_at),
    [all, chatIds],
  )
  if (list.length === 0) return null
  const first = list[0] as Scheduled
  const failed = list.some((s) => s.error)
  const text =
    list.length === 1
      ? `1 message scheduled for ${whenShort(first.send_at, now)}`
      : `${list.length} messages scheduled, the next for ${whenShort(first.send_at, now)}`
  return (
    <div className="strip">
      <button
        ref={button}
        type="button"
        className={`strip-btn ${failed ? 'failed' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <CalendarClock size={14} aria-hidden="true" />
        {text}
      </button>
      {open && button.current && (
        <Floating
          anchor={{ el: button.current }}
          label="Scheduled messages"
          className="float-list"
          side="top"
          onClose={() => setOpen(false)}
        >
          <ul className="sched-list scroll">
            {list.map((s) => (
              <ScheduledItem
                key={s.id}
                item={s}
                now={now}
                onEmpty={() => list.length === 1 && setOpen(false)}
              />
            ))}
          </ul>
        </Floating>
      )}
    </div>
  )
}

function ScheduledItem({
  item,
  now,
  onEmpty,
}: {
  item: Scheduled
  now: number
  onEmpty: () => void
}) {
  const [busy, setBusy] = useState(false)
  const { openDialog, showToast } = useStore.getState()
  const drop = (): void => useStore.setState((s) => ({ scheduled: omit(s.scheduled, item.id) }))
  const run = async (action: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(true)
    try {
      await action()
      drop()
      onEmpty()
      showToast(done)
    } catch (error) {
      setBusy(false)
      showToast(error instanceof Error ? error.message : 'That did not work', { tone: 'error' })
    }
  }
  // The program ended while it was being sent: it may or may not have gone out.
  const interrupted = item.error === 'interrupted'
  const sending = item.error === 'sending'
  return (
    <li className="sched-item">
      <span className="sched-text truncate">{item.text}</span>
      <span className={`sched-when ${item.error && !sending ? 'failed' : ''}`}>
        {interrupted
          ? 'This message may not have been sent'
          : sending
            ? 'Sending…'
            : item.error
              ? `Could not send: ${td(item.error)}`
              : whenShort(item.send_at, now)}
      </span>
      <span className="sched-actions">
        <button
          type="button"
          className="btn"
          disabled={busy || sending}
          onClick={() => void run(() => getClient().sendScheduled(item.id), 'Sent')}
        >
          {interrupted ? 'Send again' : 'Send now'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || sending}
          onClick={() => openDialog({ type: 'reschedule', id: item.id })}
        >
          Change time
        </button>
        <button
          type="button"
          className={interrupted ? 'btn' : 'mini-btn'}
          disabled={busy}
          aria-label={interrupted ? 'Discard message' : 'Delete scheduled message'}
          title={interrupted ? 'Discard' : 'Delete'}
          onClick={() =>
            void run(
              () => getClient().removeScheduled(item.id),
              interrupted ? 'Message discarded' : 'Scheduled message deleted',
            )
          }
        >
          {interrupted ? 'Discard' : <Trash2 size={15} />}
        </button>
      </span>
    </li>
  )
}

/** Shown instead of the composer when you cannot write here, with the way out. */
export function GateBar(props: {
  text: string
  actions: { label: string; run: () => void; primary?: boolean; danger?: boolean }[]
}) {
  return (
    <div className="composer-wrap">
      <div className="gate" role="group" aria-label="Writing is not possible here">
        <p>{props.text}</p>
        <div className="gate-actions">
          {props.actions.map((a) => (
            <button
              type="button"
              key={a.label}
              className={`btn ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}`}
              onClick={a.run}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export interface PendingFile {
  id: number
  file: File
  preview: string | null
  /** The size of a photo, read while it waits, so the message has its shape at once. */
  size?: { width: number; height: number }
}

/** Files waiting to be sent, in the order they go out. The text field is the caption of the first. */
export function PendingFiles(props: {
  files: PendingFile[]
  onRemove: (file: PendingFile) => void
  onMove: (file: PendingFile, delta: -1 | 1) => void
}) {
  const { files, onRemove, onMove } = props
  return (
    <ul className="composer-files" aria-label="Files to send">
      {files.map((item, i) => (
        <li key={item.id} className="composer-file">
          {item.preview ? (
            <img src={item.preview} alt="" />
          ) : (
            <span className="composer-file-icon">
              <FileIcon size={18} aria-hidden="true" />
            </span>
          )}
          <span className="file-text">
            <span className="truncate">{item.file.name}</span>
            <span>{formatFileSize(item.file.size)}</span>
          </span>
          {files.length > 1 && (
            <span className="composer-file-move">
              <button
                type="button"
                className="mini-btn"
                disabled={i === 0}
                aria-label={`Move ${item.file.name} earlier`}
                onClick={() => onMove(item, -1)}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="mini-btn"
                disabled={i === files.length - 1}
                aria-label={`Move ${item.file.name} later`}
                onClick={() => onMove(item, 1)}
              >
                <ChevronRight size={14} />
              </button>
            </span>
          )}
          <button
            type="button"
            className="mini-btn"
            aria-label={`Remove ${item.file.name}`}
            onClick={() => onRemove(item)}
          >
            <X size={14} />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Recording a voice message: live bars and time, then a preview before it is sent. */
export function RecordingBar(props: {
  live: { elapsed: number; levels: number[] } | null
  recording: Recording | null
  onCancel: () => void
  onStop: () => void
  onSend: () => void
}) {
  const { live, recording, onCancel, onStop, onSend } = props
  const url = useMemo(() => (recording ? URL.createObjectURL(recording.file) : null), [recording])
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url])
  return (
    <div className="composer-row recording" role="group" aria-label="Voice message">
      <button
        type="button"
        className="tool-btn"
        aria-label="Throw away"
        title="Throw away"
        onClick={onCancel}
      >
        <Trash2 size={17} />
      </button>
      {live ? (
        <>
          <span className="rec-dot" aria-hidden="true" />
          <div className="rec-bars" aria-hidden="true">
            {live.levels.map((l, i) => (
              <i key={i} style={{ height: `${Math.max(10, Math.round(l * 100))}%` }} />
            ))}
          </div>
          <span className="rec-time" role="timer" aria-label="Recording time">
            {formatDuration(live.elapsed)}
          </span>
          <button type="button" className="send" aria-label="Stop recording" onClick={onStop}>
            <Mic size={16} />
          </button>
        </>
      ) : (
        recording &&
        url && (
          <>
            <div className="rec-preview">
              <VoicePlayer
                src={url}
                waveform={recording.waveform}
                durationMs={recording.durationMs}
              />
            </div>
            <button type="button" className="send" aria-label="Send voice message" onClick={onSend}>
              <Send size={16} />
            </button>
          </>
        )
      )}
    </div>
  )
}

export function micMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Atrium cannot use your microphone. Allow microphone access in your system settings, then try again.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone found. Connect one and try again.'
  }
  return 'Could not start recording. Check your microphone and try again.'
}
