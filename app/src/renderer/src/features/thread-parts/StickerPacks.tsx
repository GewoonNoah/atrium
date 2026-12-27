import { Plus, X } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { getClient } from '@/api/session'
import type { Attachment, PackedSticker, StickerPack } from '@/api/types'
import { useNetwork } from '@/components/NetworkBadge'
import { Tick } from '@/components/Tick'
import { bridgeError } from '@/lib/ai'
import { useStore } from '@/store'
import { srcOf } from './save'

/** Where a sticker pack has a link that people share, with an example of one. */
const LINKS: Record<string, string> = {
  whatsapp: 'https://wa.me/stickerpack/…',
  signal: 'https://signal.art/addstickers/…',
  telegram: 'https://t.me/addstickers/…',
}

/** The networks that have packs. For another one nothing is asked. */
const PACKS = ['whatsapp', 'signal', 'telegram', 'messenger', 'instagram', 'discord', 'gmessages']

const asFile = (s: PackedSticker): Attachment => ({
  id: s.media_id,
  kind: 'sticker',
  mime: s.mime,
  name: s.label ?? '',
  url: s.url,
})

/** The sticker packs of an account on its network. */
export function StickerPacks({
  accountId,
  onPick,
}: {
  accountId: string
  onPick: (sticker: Attachment) => void
}) {
  const network = useStore((s) => s.accounts[accountId]?.network ?? '')
  if (!PACKS.includes(network)) return null
  return <Packs key={accountId} accountId={accountId} network={network} onPick={onPick} />
}

function Packs({
  accountId,
  network,
  onPick,
}: {
  accountId: string
  network: string
  onPick: (sticker: Attachment) => void
}) {
  const { name } = useNetwork(network)
  const [packs, setPacks] = useState<StickerPack[]>([])
  const [open, setOpen] = useState<StickerPack | null>(null)
  const [adding, setAdding] = useState(false)
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(
    () =>
      getClient()
        .stickerPacks(accountId)
        .then(setPacks, () => undefined), // without packs the other stickers are still there
    [accountId],
  )
  useEffect(() => void load(), [load])

  const show = async (url: string, add = false): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      setOpen(await getClient().openStickerPack(accountId, url, add))
      if (add) {
        setAdding(false)
        setLink('')
        await load()
      }
    } catch (e) {
      setError(bridgeError(e, 'Could not get these stickers. Try again.'))
    }
    setBusy(false)
  }
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (link.trim() && !busy) void show(link.trim(), true)
  }
  const forget = async (pack: StickerPack): Promise<void> => {
    try {
      await getClient().forgetStickerPack(accountId, pack.url)
      setOpen(null)
      await load()
    } catch (e) {
      setError(bridgeError(e, 'Could not remove this pack. Try again.'))
    }
  }

  const example = LINKS[network]
  if (packs.length === 0 && !example) return null
  const stickers = open?.stickers ?? []
  const added = open && packs.some((p) => p.url === open.url && p.added)

  return (
    <section aria-label={`Stickers of ${name}`}>
      <h3 className="sticker-head">{name}</h3>
      <div className="sticker-packs">
        {packs.map((p) => (
          <button
            type="button"
            className="btn small"
            key={p.url}
            aria-pressed={open?.url === p.url}
            disabled={busy}
            onClick={() => (open?.url === p.url ? setOpen(null) : void show(p.url))}
          >
            <bdi>{p.name}</bdi>
          </button>
        ))}
        {example && !adding && (
          <button type="button" className="btn small" onClick={() => setAdding(true)}>
            <Plus size={13} aria-hidden="true" /> Add a pack
          </button>
        )}
      </div>
      {adding && (
        <form className="sticker-add" onSubmit={submit}>
          <input
            className="input"
            autoFocus
            value={link}
            placeholder={example}
            aria-label="Link of the sticker pack"
            onChange={(e) => setLink(e.target.value)}
          />
          <button type="submit" className="btn primary" disabled={busy || !link.trim()}>
            Add
          </button>
        </form>
      )}
      {error && (
        <p className="emoji-note" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <span className="spinner emoji-loading" role="status" aria-label="Loading stickers" />
      )}
      {open && !busy && (
        <>
          <div className="sticker-grid">
            {stickers.map((s) => (
              <button
                type="button"
                key={s.id}
                aria-label={s.label || 'Sticker'}
                onClick={() => onPick(asFile(s))}
              >
                {s.mime.startsWith('video/') ? (
                  <video src={srcOf(s)} autoPlay loop muted playsInline aria-hidden="true" />
                ) : (
                  <img src={srcOf(s, 120)} alt="" loading="lazy" draggable={false} />
                )}
                <Tick />
              </button>
            ))}
          </div>
          {open.moving ? (
            <p className="emoji-note">
              {open.moving === 1
                ? `1 moving sticker only works in the app of ${name}.`
                : `${open.moving} moving stickers only work in the app of ${name}.`}
            </p>
          ) : null}
          {added && (
            <button type="button" className="btn small" onClick={() => void forget(open)}>
              <X size={13} aria-hidden="true" /> Remove this pack
            </button>
          )}
        </>
      )}
    </section>
  )
}
