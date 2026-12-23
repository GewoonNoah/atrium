import type { ChatRule, ChatRuleThen, ChatRuleWhen, Label, NewChatRule } from '@/api/types'
import { networkInfo } from './networks'
import type { Network, NetworkID } from '@/api/types'

export const emptyChatRule = (): NewChatRule => ({ name: '', enabled: true, when: {}, then: {} })

export const hasWhen = (w: ChatRuleWhen): boolean =>
  [w.from, w.chat, w.text, w.networks, w.kinds].some((l) => !!l?.length) ||
  w.has_files !== undefined

export const hasThen = (r: Pick<ChatRule, 'then' | 'stop'>): boolean =>
  !!(
    r.then.label ||
    r.then.archive ||
    r.then.mute ||
    r.then.low_priority ||
    r.then.read ||
    r.then.notify ||
    r.stop
  )

const either = (words: string[]): string =>
  words.length < 2
    ? `“${words[0] ?? ''}”`
    : `${words
        .slice(0, -1)
        .map((w) => `“${w}”`)
        .join(', ')} or “${words.at(-1) ?? ''}”`

const KINDS = { dm: 'Direct chats', group: 'Groups', channel: 'Channels' } as const

/** What a rule looks at, one line for each condition. */
export function whenLines(
  w: ChatRuleWhen,
  networks: Record<NetworkID, Network> = {} as Record<NetworkID, Network>,
): string[] {
  const out: string[] = []
  if (w.from?.length) out.push(`The sender has ${either(w.from)}`)
  if (w.chat?.length) out.push(`The chat is called ${either(w.chat)}`)
  if (w.text?.length) out.push(`The text has ${either(w.text)}`)
  if (w.networks?.length) out.push(w.networks.map((n) => networkInfo(networks, n).name).join(', '))
  if (w.kinds?.length) out.push(...w.kinds.map((k) => KINDS[k]))
  if (w.has_files !== undefined) out.push(w.has_files ? 'It has files' : 'It has no files')
  return out
}

/** What a rule does, or did, one line for each thing. */
export function thenLines(
  t: ChatRuleThen,
  labels: Record<string, Label> = {},
  stop = false,
): string[] {
  const out: string[] = []
  if (t.label) {
    const label = labels[t.label]
    out.push(label ? `Label ${label.name}` : 'A label that is gone')
  }
  if (t.archive) out.push('Archive')
  if (t.mute) out.push('Mute')
  if (t.low_priority) out.push('Low priority')
  if (t.read) out.push('Mark as read')
  if (t.notify === 'never') out.push('No notification')
  if (t.notify === 'always') out.push('Always a notification')
  if (stop) out.push('Leave out the rules after it')
  return out
}
