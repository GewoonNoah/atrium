import { Download, File as FileIcon, Film, Image as ImageIcon } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import type { Attachment, Message } from '@/api/types'
import { displayName } from '@/lib/files'
import { useStore } from '@/store'
import { useFetch, useFetchWhenSeen } from '../useFetch'
import { stageOf } from '../viewer/kind'
import { fileFacts, fileType, isHeic, splitName } from './fileType'
import { whyNotHere } from './missing'
import { openInViewer } from './open'
import { createPending } from './pending'
import { LateSpinner } from './Placeholder'
import { saveAttachments } from './save'

const KIND_NAMES: Partial<Record<Attachment['kind'], string>> = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  sticker: 'Sticker',
}

export function Badge({ attachment: a }: { attachment: Attachment }) {
  const type = a.kind === 'file' || isHeic(a) ? fileType(a) : null
  const Icon = a.kind === 'video' ? Film : a.kind === 'image' ? ImageIcon : FileIcon
  return (
    <span className="file-type" data-type={type?.tone} aria-hidden="true">
      {type ? type.label : <Icon size={20} />}
    </span>
  )
}

/**
 * A file, here or not: the same card. One press opens it, and fetches it first when it is not here.
 */
export function FileCard({
  attachment: a,
  message,
  onFetch,
}: {
  attachment: Attachment
  message: Message
  /** Told of a press that fetches, for a card that is replaced when the file arrives. */
  onFetch?: () => void
}) {
  const get = useFetch(message, a)
  const { place, waits } = useFetchWhenSeen<HTMLDivElement>(a, get)
  const [pending] = useState(createPending)
  const factsId = useId()

  const here = !a.state
  const coming = waits || a.state === 'queued' || get.asking
  const why = here || a.state === 'queued' ? '' : whyNotHere(a)
  const named = a.kind === 'file' || a.kind === 'audio' || isHeic(a)
  const name = (named && displayName(a.name)) || KIND_NAMES[a.kind] || 'File'
  const reader = !isHeic(a) && stageOf({ ...a, state: undefined }) !== 'other'
  const act = (): void => {
    if (reader) openInViewer(message, a)
    else void saveAttachments([a])
  }
  const pressable = here || (a.state !== 'gone' && !!a.retry_ref)
  const press = (): void => {
    if (here) return act()
    pending.press()
    onFetch?.()
    if (a.state !== 'queued') get.fetchIt()
  }

  const failed = !!get.error || a.state === 'failed' || a.state === 'gone'
  useEffect(() => {
    if (failed) pending.drop()
  }, [failed, pending])
  useEffect(() => {
    // Not over something else that was opened in the meantime.
    if (here && pending.take() && !useStore.getState().lightbox) act()
    // Only its arrival matters; `act` is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here])

  const again = !here && pressable && a.state !== 'on_demand' && !coming
  const [head, tail] = splitName(name)
  const facts = [...fileFacts(a), why].filter(Boolean).join(' · ')
  const label = again
    ? `Try again: ${name}`
    : reader
      ? `Open ${name}`
      : pressable
        ? `Save ${name}`
        : name
  const content = (
    <>
      <Badge attachment={a} />
      <span className="file-text">
        {/* dir="auto" so that a name from right to left keeps its two parts in order. */}
        <span className="file-name" dir="auto">
          <span className="file-head">{head}</span>
          {tail && <span className="file-tail">{tail}</span>}
        </span>
        {facts && (
          <span className="file-facts" id={factsId}>
            {facts}
          </span>
        )}
        {get.error && (
          <span className="file-error" role="alert">
            {get.error}
          </span>
        )}
        {again && <span className="file-again">Try again</span>}
      </span>
      {coming ? (
        <span className="file-end" role="status" aria-label="Downloading…">
          <LateSpinner />
        </span>
      ) : (
        (here ? !reader : a.state === 'on_demand') && (
          <span className="file-end">
            <Download size={16} aria-hidden="true" />
          </span>
        )
      )}
    </>
  )

  return (
    <div ref={place} className="file-row">
      {pressable ? (
        <button
          type="button"
          className="file"
          data-state={a.state}
          title={name}
          aria-label={label}
          aria-describedby={facts ? factsId : undefined}
          aria-busy={coming || undefined}
          onClick={press}
        >
          {content}
        </button>
      ) : (
        <div
          className="file file-missing"
          data-state={a.state}
          title={name}
          role="group"
          aria-label={name}
          aria-describedby={facts ? factsId : undefined}
          aria-busy={coming || undefined}
        >
          {content}
        </div>
      )}
      {here && reader && (
        <button
          type="button"
          className="icon-btn"
          aria-label={`Save ${name}`}
          title="Save"
          onClick={() => void saveAttachments([a])}
        >
          <Download size={16} />
        </button>
      )}
    </div>
  )
}
