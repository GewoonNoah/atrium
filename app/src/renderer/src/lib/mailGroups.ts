import type { Mailbox } from '@/api/mail'

/** The mailboxes of a group, or one mailbox that is in none. */
export interface BoxBlock {
  /** Empty for a mailbox by itself. */
  group: string
  boxes: Mailbox[]
}

/** A place in the list for one mailbox, as the core takes it. */
export interface BoxMove {
  id: string
  position: number
}

/** The list in parts. A group stands where the first of its mailboxes is, as in the core. */
export function boxBlocks(boxes: readonly Mailbox[]): BoxBlock[] {
  const groups = new Map<string, BoxBlock>()
  const out: BoxBlock[] = []
  for (const box of boxes) {
    const group = box.group ?? ''
    const known = group ? groups.get(group) : undefined
    if (known) {
      known.boxes.push(box)
      continue
    }
    const block = { group, boxes: [box] }
    if (group) groups.set(group, block)
    out.push(block)
  }
  return out
}

/** The same list with the mailboxes of a group after each other. */
export const groupBoxes = (boxes: readonly Mailbox[]): Mailbox[] =>
  boxBlocks(boxes).flatMap((b) => b.boxes)

export const groupNames = (boxes: readonly Mailbox[]): string[] =>
  boxBlocks(boxes).flatMap((b) => (b.group ? [b.group] : []))

/** Two parts change places when the first mailbox of the lower one goes up: the rest follows it. */
function swap(boxes: readonly Mailbox[], at: number, by: 1 | -1): BoxMove | null {
  const blocks = boxBlocks(boxes)
  const upper = blocks[Math.min(at, at + by)]?.boxes[0]
  const lower = blocks[Math.max(at, at + by)]?.boxes[0]
  if (!upper || !lower) return null
  return { id: lower.id, position: groupBoxes(boxes).indexOf(upper) }
}

/** What moves a group one part up or down; null when it is there already. */
export function stepGroup(boxes: readonly Mailbox[], group: string, by: 1 | -1): BoxMove | null {
  const at = boxBlocks(boxes).findIndex((b) => b.group === group)
  return at < 0 ? null : swap(boxes, at, by)
}

/** What moves a mailbox one place up or down. In a group it stays in there. */
export function stepBox(boxes: readonly Mailbox[], id: string, by: 1 | -1): BoxMove | null {
  const blocks = boxBlocks(boxes)
  const at = blocks.findIndex((b) => b.boxes.some((box) => box.id === id))
  const block = blocks[at]
  if (!block) return null
  if (!block.group) return swap(boxes, at, by)
  const next = block.boxes[block.boxes.findIndex((b) => b.id === id) + by]
  return next ? { id, position: groupBoxes(boxes).indexOf(next) } : null
}
