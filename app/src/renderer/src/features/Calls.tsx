import { Tick } from '@/components/Tick'
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneOff,
  ScreenShare,
  ScreenShareOff,
  Video,
  VideoOff,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Call } from '@/api/types'
import { useCalls } from '@/calls'
import { canShare } from '@/calls/share'
import { callStatus, clock } from '@/calls/text'
import { Avatar } from '@/components/Avatar'
import { NetworkBadge } from '@/components/NetworkBadge'
import { viaName } from '@/lib/accounts'
import { isMuted } from '@/lib/chats'
import { networkInfo } from '@/lib/networks'
import { isQuiet } from '@/lib/prefs'
import { ring } from '@/lib/sound'
import { atriumInUse } from '@/lib/front'
import { leads } from '@/lib/page'
import { notify } from '@/lib/notify'
import { wasShown } from '@/lib/shown'
import { useStore } from '@/store'
import { SharePicker } from './SharePicker'

/** Everything about calls that shows over the app: who calls, and the call that goes on here. */
export function Calls() {
  const solo = useStore((s) => !leads(s))
  const calls = useCalls((s) => s.calls)
  const starting = useCalls((s) => s.starting)
  const busy = useCalls((s) => !!s.mine || !!s.starting || !!s.over)
  const choice = useCalls((s) => s.choice)
  const incoming = Object.values(calls).filter(
    (c) => c.state === 'ringing' && !c.outgoing && !c.client,
  )
  // While the microphone opens for a call that was just answered, it does not ring any more.
  const ringing = incoming.filter((c) => !starting || (c.chat_id ?? '') !== starting.chatId)
  if (!busy && (solo || ringing.length === 0)) return null
  return (
    <>
      <div className="calls">
        {!solo && ringing.map((c) => <Incoming key={c.id} call={c} />)}
        {busy && <CallPanel />}
      </div>
      {choice && <SharePicker choice={choice} />}
    </>
  )
}

/** Who it is, as this person named them. */
function useWho(call: Pick<Call, 'chat_id' | 'name' | 'avatar_url'>) {
  const chat = useStore((s) => (call.chat_id ? s.chats[call.chat_id] : undefined))
  return {
    name: chat?.title || call.name || 'Unknown',
    photo: chat?.avatar_url ?? call.avatar_url,
    seed: chat?.contact_id ?? call.chat_id,
    muted: chat ? isMuted(chat, Date.now()) : false,
  }
}

function Incoming({ call }: { call: Call }) {
  const { name, photo, seed, muted } = useWho(call)
  const network = useStore((s) => networkInfo(s.networks, call.network).name)
  const inCall = useCalls((s) => s.mine !== null)
  const { answer, decline } = useCalls.getState()

  useEffect(() => {
    const { prefs } = useStore.getState()
    if (atriumInUse()) wasShown([call.id])
    if (muted || !prefs.notifications || isQuiet(prefs, Date.now())) return
    if (!atriumInUse()) {
      const body = call.video ? 'Incoming video call' : 'Incoming call'
      const via = viaName(useStore.getState().accounts, call.account_id ?? '', network)
      notify({ title: `${name} · ${via}`, body: `📞 ${body}`, chatId: call.chat_id ?? '' }, body, {
        name,
        seed: seed ?? name,
        url: photo,
        network: call.network,
      })
    }
    // In a call the sound of the phone would go right through the other person.
    if (prefs.sound === 'none' || inCall) return
    return ring('in')
    // Once per call: a new name or setting does not make it ring again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.id, inCall])

  return (
    <section className="call ring" role="alertdialog" aria-label={`${name} is calling`}>
      <div className="call-who">
        <Avatar name={name} seed={seed} url={photo} size={44} networks={[call.network]} />
        <span className="call-title">
          <strong className="truncate">{name}</strong>
          <span className="truncate">
            {call.video ? `Video call on ${network}` : `Call on ${network}`}
          </span>
        </span>
      </div>
      {inCall && <p className="call-note">Answering ends the call you are in.</p>}
      <div className="call-answer">
        <button className="btn call-no" onClick={() => void decline(call.id)}>
          <PhoneOff size={16} aria-hidden="true" /> Decline
          <Tick />
        </button>
        {call.video && (
          <Tool
            icon={Phone}
            label="Answer without camera"
            onClick={() => void answer(call.id, false)}
          />
        )}
        <button className="btn call-yes" onClick={() => void answer(call.id, call.video)}>
          {call.video ? (
            <Video size={16} aria-hidden="true" />
          ) : (
            <Phone size={16} aria-hidden="true" />
          )}{' '}
          Pick up
          <Tick />
        </button>
      </div>
    </section>
  )
}

function Tool(props: {
  icon: LucideIcon
  label: string
  /** It stands out: what the label offers to turn on is off now. */
  off?: boolean
  /** Something that people should not forget goes on. */
  on?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
}) {
  const { icon: Icon, label, off, on, disabled, className = '', onClick } = props
  return (
    <button
      type="button"
      className={`call-tool ${className}`}
      aria-label={label}
      data-off={off || undefined}
      data-on={on || undefined}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={18} aria-hidden="true" />
      <Tick />
    </button>
  )
}

/** The call in this window: from the moment somebody clicks until just after it ended. */
function CallPanel() {
  const mine = useCalls((s) => s.mine)
  const starting = useCalls((s) => s.starting)
  const over = useCalls((s) => s.over)
  const current = useCalls((s) => (s.mine ? s.calls[s.mine.id] : undefined))
  const call = current ?? over
  const { hangUp, setMuted, setCamera, setScreen, dismissOver } = useCalls.getState()
  const [large, setLarge] = useState(false)
  const { name, photo, seed } = useWho(
    call ?? { chat_id: starting?.chatId, name: starting?.name ?? '' },
  )

  // In a call without the core in between, only this window knows what the other side does.
  const peer = {
    muted: mine?.peer?.muted ?? call?.peer_muted ?? false,
    video: mine?.peer?.video ?? call?.peer_video ?? false,
    rotation: mine?.peer?.rotation ?? call?.peer_rotation ?? 0,
  }
  const live = current?.state === 'active'
  const picture = live && peer.video
  const own = mine?.screen ?? mine?.camera ?? null
  const canLarge = !!mine && (picture || !!own)
  const isLarge = large && canLarge

  const waits = current?.state === 'ringing' && current.outgoing
  useEffect(() => (waits ? ring('out') : undefined), [waits])

  useEffect(() => {
    if (!isLarge) return
    const small = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setLarge(false)
    }
    window.addEventListener('keydown', small, true)
    return () => window.removeEventListener('keydown', small, true)
  }, [isLarge])

  const status = call ? callStatus(call) : 'Calling…'
  return (
    <section
      className={`call ${picture || own ? 'with-picture' : ''}`}
      data-size={isLarge ? 'large' : 'small'}
      aria-label={`Call with ${name}`}
    >
      {mine && (picture || own) && (
        <div className="call-stage">
          {picture ? (
            mine.video ? (
              <Stream stream={mine.video} rotation={peer.rotation} />
            ) : (
              <Picture canvas={mine.canvas} rotation={peer.rotation} />
            )
          ) : (
            <Avatar name={name} seed={seed} url={photo} size={isLarge ? 120 : 72} />
          )}
          {own && <Stream stream={own} self={mine.screen ? 'screen' : 'camera'} />}
        </div>
      )}
      <div className="call-who">
        {!(mine && (picture || own)) && (
          <Avatar
            name={name}
            seed={seed}
            url={photo}
            size={44}
            networks={call ? [call.network] : undefined}
          />
        )}
        <span className="call-title">
          <strong className="truncate">{name}</strong>
          <span className="truncate">
            <span role="status">{status}</span>
            {live && <Length since={current.started_at ?? current.created_at} />}
            {live && peer.muted && (
              <span className="call-muted">
                <MicOff size={12} aria-hidden="true" /> Muted
              </span>
            )}
          </span>
        </span>
        {call && (picture || own) && <NetworkBadge id={call.network} size={18} />}
      </div>
      {!call || mine ? (
        <div className="call-tools">
          <Tool
            icon={mine?.muted ? MicOff : Mic}
            label={mine?.muted ? 'Turn on your microphone' : 'Turn off your microphone'}
            off={mine?.muted ?? false}
            disabled={!mine}
            onClick={() => setMuted(!mine?.muted)}
          />
          <Tool
            icon={mine?.camera ? Video : VideoOff}
            label={mine?.camera ? 'Turn off your camera' : 'Turn on your camera'}
            off={!mine?.camera}
            // Whether the other side takes a picture is only known once they are there.
            disabled={!mine || mine.cameraBusy || (!live && !mine.camera)}
            onClick={() => void setCamera(!mine?.camera)}
          />
          {canShare() && (
            <Tool
              icon={mine?.screen ? ScreenShareOff : ScreenShare}
              label={mine?.screen ? 'Stop sharing your screen' : 'Share your screen'}
              on={!!mine?.screen}
              disabled={!mine || (!mine.screen && (mine.cameraBusy || !live))}
              onClick={() => void setScreen(!mine?.screen)}
            />
          )}
          {canLarge && (
            <Tool
              icon={isLarge ? Minimize2 : Maximize2}
              label={isLarge ? 'Make smaller' : 'Make larger'}
              onClick={() => setLarge(!isLarge)}
            />
          )}
          <Tool icon={PhoneOff} label="Hang up" className="end" onClick={hangUp} />
        </div>
      ) : (
        <div className="call-tools">
          <button className="btn" onClick={dismissOver}>
            Close
          </button>
        </div>
      )}
    </section>
  )
}

function Length({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="call-length">{clock(now - since)}</span>
}

const turned = (rotation: number): CSSProperties | undefined =>
  rotation
    ? {
        transform: `rotate(${rotation}deg)`,
        // Lying on its side, the width of the picture is the height of its place.
        ...(rotation % 180 ? { width: '100cqh', height: '100cqw' } : {}),
      }
    : undefined

function Stream(props: { stream: MediaStream; rotation?: number; self?: 'camera' | 'screen' }) {
  const { stream, rotation = 0, self } = props
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!video.current) return
    video.current.srcObject = stream
    void video.current.play().catch(() => undefined)
  }, [stream])
  return (
    <video
      ref={video}
      className={self ? 'call-self' : 'call-picture'}
      data-of={self}
      style={turned(rotation)}
      // The sound comes from an element of its own.
      muted
      playsInline
      aria-label={self === 'screen' ? 'Your screen' : self ? 'Your camera' : undefined}
    />
  )
}

/** The canvas belongs to the call and not to React: pictures keep coming while this comes and goes. */
function Picture({ canvas, rotation }: { canvas: HTMLCanvasElement; rotation: number }) {
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => {
    place.current?.replaceChildren(canvas)
  }, [canvas])
  return <div ref={place} className="call-picture" style={turned(rotation)} />
}
