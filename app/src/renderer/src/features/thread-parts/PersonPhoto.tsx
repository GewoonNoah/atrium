import { useState } from 'react'
import { getClient } from '@/api/session'
import type { Contact, Identity } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { useNetwork } from '@/components/NetworkBadge'
import { Tick } from '@/components/Tick'
import { bridgeError } from '@/lib/ai'
import { chosenPhoto } from '@/lib/personPhoto'
import { useStore } from '@/store'

/** Of which account you see the photo, for a person who has one on several. */
export function PersonPhoto({ contact }: { contact: Contact }) {
  const [busy, setBusy] = useState(false)
  const photos = contact.identities.filter((i) => i.avatar_url)
  if (photos.length < 2) return null
  const chosen = chosenPhoto(contact.identities)

  const choose = async (identity: Identity | null): Promise<void> => {
    setBusy(true)
    try {
      const updated = await getClient().chooseContactPhoto(contact.id, identity)
      useStore.setState((s) => ({ contacts: { ...s.contacts, [updated.id]: updated } }))
    } catch (e) {
      useStore.getState().showToast(bridgeError(e, 'Could not change the photo'), { tone: 'error' })
    }
    setBusy(false)
  }

  return (
    <section>
      <h3 className="section-label">Photo</h3>
      <div className="photo-choices" role="group" aria-label="Photo">
        <button
          type="button"
          className="btn"
          aria-pressed={!chosen}
          disabled={busy}
          onClick={() => void choose(null)}
        >
          Automatic
          <Tick />
        </button>
        {photos.map((identity) => (
          <Choice
            key={`${identity.account_id}:${identity.network}:${identity.remote_id}`}
            identity={identity}
            named={photos.filter((i) => i.network === identity.network).length > 1}
            on={identity === chosen}
            disabled={busy}
            onClick={() => void choose(identity)}
          />
        ))}
      </div>
    </section>
  )
}

function Choice(props: {
  identity: Identity
  /** There are more of this network. */
  named: boolean
  on: boolean
  disabled: boolean
  onClick: () => void
}) {
  const { identity } = props
  const { name: network } = useNetwork(identity.network)
  const who = props.named ? identity.handle || identity.name : ''
  return (
    <button
      type="button"
      className="btn"
      aria-pressed={props.on}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Avatar name={identity.name || network} url={identity.avatar_url} size={24} />
      <span className="truncate">{who ? `${network} · ${who}` : network}</span>
      <Tick />
    </button>
  )
}
