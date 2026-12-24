import type { Attachment, Message } from '@/api/types'
import type { StatusGroup } from '@/lib/status'

/** The photo or video of an update, also when its file is not here yet. */
export const mediaOf = (m: Message): Attachment | undefined =>
  m.attachments.find((a) => a.kind === 'image' || a.kind === 'video')

/** The core can be asked for this file. Also while it is queued: that may be from before a restart. */
export const fetchable = (a: Attachment): boolean =>
  !!a.retry_ref && ['on_demand', 'queued', 'failed'].includes(a.state ?? '')

/** The file will not come. One that failed gets another try when it is opened. */
export function isLost(a: Attachment, asked: boolean): boolean {
  if (!a.state || a.state === 'queued' || a.state === 'on_demand') return false
  return a.state !== 'failed' || asked || !a.retry_ref
}

/** What shows after an update: the next one of the same person, or the first new one of who follows. */
export const nextUp = (
  group: StatusGroup,
  index: number,
  after?: StatusGroup,
): Message | undefined => group.items[index + 1] ?? after?.items[Math.max(0, after.firstNew)]
