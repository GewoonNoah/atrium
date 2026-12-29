import { Copy, ExternalLink, Smartphone, UsersRound } from 'lucide-react'
import { useState } from 'react'
import { getClient } from '@/api/session'
import type { BotButton, Message } from '@/api/types'
import { useNetwork } from '@/components/NetworkBadge'
import { bridgeError } from '@/lib/ai'
import { webUrl } from '@/lib/links'
import { plainText } from '@/lib/richtext'
import { useStore } from '@/store'
import { copyText } from '../messageActions'
import { fullDate } from './format'

/** The buttons that a bot put under its message, in its own rows. */
export function BotButtons({ message }: { message: Message }) {
  const { name } = useNetwork(message.network)
  const [busy, setBusy] = useState<string | null>(null)
  const buttons = message.buttons ?? []
  if (message.deleted || buttons.length === 0) return null

  const press = (button: BotButton): void => {
    if (busy) return
    setBusy(button.id)
    getClient()
      .pressButton(message.id, button.id)
      .catch((e: unknown) =>
        useStore
          .getState()
          .showToast(bridgeError(e, 'The bot did not answer. Try again.'), { tone: 'error' }),
      )
      .finally(() => setBusy(null))
  }

  const rows = [...new Set(buttons.map((b) => b.row))]
  return (
    <div className="bot-buttons" role="group" aria-label="Buttons of the bot">
      {rows.map((row) => (
        <div key={row}>
          {buttons
            .filter((b) => b.row === row)
            .map((b) => {
              const url = b.kind === 'link' && b.url ? webUrl(b.url) : null
              if (url)
                return (
                  <a
                    key={b.id}
                    className="btn"
                    href={url}
                    title={url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span className="truncate">{b.label}</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )
              const works = b.kind === 'press' || b.kind === 'copy'
              return (
                <button
                  key={b.id}
                  type="button"
                  className={b.style === 'primary' ? 'btn primary' : 'btn'}
                  disabled={!works || busy === b.id}
                  title={works ? b.label : `This button only works in the app of ${name}`}
                  onClick={() => (b.kind === 'copy' ? copyText(b.text ?? '') : press(b))}
                >
                  <span className="truncate">{b.label}</span>
                  {b.kind === 'copy' && <Copy size={12} aria-hidden="true" />}
                  {!works && <Smartphone size={12} aria-hidden="true" />}
                </button>
              )
            })}
        </div>
      ))}
    </div>
  )
}

/** An invitation to a group, with a button to join. */
export function InviteCard({ message }: { message: Message }) {
  const [busy, setBusy] = useState(false)
  const invite = message.invite
  if (!invite || message.deleted) return null
  const over = !!invite.until && invite.until < Date.now()

  const join = async (): Promise<void> => {
    const { showToast } = useStore.getState()
    setBusy(true)
    try {
      await getClient().acceptInvite(message.id)
      showToast(`You joined ${invite.name}. The chat appears in a moment.`, { tone: 'done' })
    } catch (e) {
      showToast(bridgeError(e, 'Could not join. Try again.'), { tone: 'error' })
    }
    setBusy(false)
  }

  return (
    <div className="invite-card in-thread">
      <b dir="auto">
        <UsersRound size={15} aria-hidden="true" /> {invite.name || 'Unnamed chat'}
      </b>
      <span>Invitation to a group</span>
      {invite.topic && <p dir="auto">{plainText(invite.topic)}</p>}
      {!!invite.until && (
        <span>{over ? 'This invitation has ended' : `Works until ${fullDate(invite.until)}`}</span>
      )}
      {!message.sender.is_me && !over && (
        <button type="button" className="btn primary" disabled={busy} onClick={() => void join()}>
          Join
        </button>
      )}
    </div>
  )
}
