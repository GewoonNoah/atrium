import { getClient } from '@/api/session'
import { customEmoji } from '@/lib/customEmoji'

/** The emoji of a reaction, as a picture when the network made it itself. */
export function ReactionEmoji({ value }: { value: string }) {
  const custom = customEmoji(value)
  if (!custom) return <>{value}</>
  return (
    <img
      className="reaction-picture"
      src={getClient().mediaUrl(custom.url)}
      alt={`:${custom.name}:`}
      title={`:${custom.name}:`}
      draggable={false}
    />
  )
}
