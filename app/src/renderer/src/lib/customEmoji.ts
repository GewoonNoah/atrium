/** An emoji that a network made itself, such as those of a Slack workspace: a picture with a name. */
export interface CustomEmoji {
  /** The address of the picture, relative like that of a file. */
  url: string
  name: string
}

/** Reads the key of a reaction: null for an ordinary emoji. */
export function customEmoji(key: string): CustomEmoji | null {
  const found = /^emoji:([^:]+):(.+)$/.exec(key)
  return found ? { url: `/v1/media/${found[1]}`, name: found[2]! } : null
}

/** A reaction as text, for a screen reader or a sentence. */
export function reactionName(key: string): string {
  const custom = customEmoji(key)
  return custom ? `:${custom.name}:` : key
}
