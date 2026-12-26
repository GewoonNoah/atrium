import type { Writer } from './notification'

/**
 * What each chat gave a notification about since it was last read. A chat has one notification: a
 * new message comes below the ones before it. core/internal/push does the same for browsers.
 */
const LINES = 4
/** About one line on the screen: older ones may not push the newest out of the notification. */
const OLDER = 40

interface Line {
  id: string
  /** Without who wrote it. */
  text: string
  /** Who wrote it, in a chat where the title does not tell. */
  writer?: Writer
  photo?: string
}

interface Pile {
  /** The newest first. */
  lines: Line[]
  count: number
}

const piles = new Map<string, Pile>()

const short = (text: string, max: number): string => {
  const signs = [...text]
  return signs.length > max ? `${signs.slice(0, max).join('')}…` : text
}

export function pileUp(chatId: string, line: Line): number {
  const pile = piles.get(chatId) ?? { lines: [], count: 0 }
  pile.lines = [line, ...pile.lines].slice(0, LINES)
  pile.count += 1
  piles.set(chatId, pile)
  return pile.count
}

/** A line with who wrote it, unless the line above it says that already. */
function named({ text, writer }: Line, above?: Writer): string {
  if (!writer) return text
  const said = above ? above.id === writer.id && above.name === writer.name : writer.isChat
  return said ? text : `${writer.name}: ${text}`
}

/** The lines of a chat, the newest at the bottom, above `last` when that is given. */
export function pileText(chatId: string, last?: string): string {
  const lines = (piles.get(chatId)?.lines ?? [])
    .slice(0, last === undefined ? LINES : LINES - 1)
    .reverse()
    .map((l, i, all) => named(l, all[i - 1]?.writer))
  return (last === undefined ? lines : [...lines, last])
    .map((text, i, all) => short(text, i === all.length - 1 ? 300 : OLDER))
    .join('\n')
}

/** The newest photo in those lines. */
export const pilePhoto = (chatId: string): string | undefined =>
  piles.get(chatId)?.lines.find((l) => l.photo)?.photo

/** A message was edited, or taken back when there is no text. */
export function amendPile(chatId: string, id: string, text: string | null): void {
  const pile = piles.get(chatId)
  const line = pile?.lines.find((l) => l.id === id)
  if (!pile || !line) return
  if (text !== null) line.text = text
  else {
    pile.lines = pile.lines.filter((l) => l !== line)
    pile.count -= 1
    if (pile.count <= 0) piles.delete(chatId)
  }
}

export const dropPile = (chatId: string): boolean => piles.delete(chatId)
