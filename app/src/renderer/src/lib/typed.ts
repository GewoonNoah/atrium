import type { Typed } from '@/api/types'

/** What a line in the chat says about people who began to write and sent nothing. */
export function typedText(entries: Typed[]): string {
  const [a = '', b, c, ...more] = [...new Set(entries.map((e) => e.name))]
  if (b === undefined) {
    if (entries[0]?.voice) return `${a} recorded a voice message, but did not send it`
    return entries.length === 1
      ? `${a} typed, but sent nothing`
      : `${a} typed ${entries.length} times, but sent nothing`
  }
  if (c === undefined) return `${a} and ${b} typed, but sent nothing`
  if (more.length === 0) return `${a}, ${b} and ${c} typed, but sent nothing`
  return `${a}, ${b} and ${more.length + 1} others typed, but sent nothing`
}
