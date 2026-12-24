import { Phone, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Video } from 'lucide-react'
import type { Message } from '@/api/types'
import { useCalls } from '@/calls'
import { canCallBack, isMissed, recordDetail, recordTitle } from '@/calls/text'
import { useStore } from '@/store'

/** Which way a call went, and whether it was missed, in one picture. */
export function CallIcon({ message, size }: { message: Message; size: number }) {
  const { result } = message.call ?? {}
  const Icon = isMissed(message)
    ? PhoneMissed
    : result && result !== 'answered' && result !== 'elsewhere'
      ? PhoneOff
      : message.sender.is_me
        ? PhoneOutgoing
        : PhoneIncoming
  return <Icon size={size} aria-hidden="true" />
}

/** A call in its chat: what it was, how long it took, and a button to call again. */
export function CallCard({ message }: { message: Message }) {
  const chat = useStore((s) => s.chats[message.chat_id])
  const busy = useCalls((s) => !!s.mine || !!s.starting)
  if (!message.call || message.deleted) return null
  const video = !!message.call.video
  const again = message.sender.is_me ? 'Call again' : 'Call back'
  // The title of a missed call says that nobody answered, but not of whom that was asked.
  const detail = isMissed(message) ? 'You did not answer' : recordDetail(message)
  return (
    <div className="call-card" data-missed={isMissed(message) || undefined}>
      <span className="call-card-icon">
        <CallIcon message={message} size={18} />
      </span>
      <span className="contact-name">
        <b>{recordTitle(message)}</b>
        {detail && <span className="call-length">{detail}</span>}
      </span>
      {!message.call.group && canCallBack(chat) && (
        <button
          type="button"
          className="icon-btn"
          aria-label={again}
          title={again}
          disabled={busy}
          onClick={() =>
            void useCalls.getState().start(chat.id, video && !!chat.capabilities.video_call)
          }
        >
          {video ? <Video size={18} /> : <Phone size={18} />}
        </button>
      )}
    </div>
  )
}
