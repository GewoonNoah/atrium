import { displayName } from './files'
import { tcore } from './i18n'

/** A part of a message in one line. */
export interface Part {
  text: string
  bold?: boolean
}

/** More than fits in any row. The rest is not worth looking at. */
const LONGEST = 2000

const MARKS = new RegExp(
  [
    /(?<ticks>`+)(?<code>.+?)\k<ticks>/,
    // [name](address), where the name can have one pair of brackets itself.
    /\[(?<name>(?:[^[\]]|\[[^[\]]*\])+)\]\((?:<[^<>]*>|(?:https?:|mailto:)[^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)\)/,
    /(?<stars>\*{2,3})(?![\s*])(?<strong>.+?)(?<![\s*])\k<stars>(?!\*)/,
    // One star or line only around whole words: 2*3*4 and snake_case_names are just text.
    /(?<![\p{L}\p{N}*])\*(?![\s*])(?<star>[^*]+?)(?<!\s)\*(?![\p{L}\p{N}*])/u,
    /(?<![\p{L}\p{N}_])_(?![\s_])(?<italic>[^_]+?)(?<!\s)_(?![\p{L}\p{N}_])/u,
    /~~(?!\s)(?<struck>.+?)(?<!\s)~~/,
  ]
    .map((r) => r.source)
    .join('|'),
  'gu',
)

function marks(text: string, bold: boolean, out: Part[]): void {
  const add = (value: string, strong: boolean): void => {
    if (!value) return
    const last = out.at(-1)
    if (last && !!last.bold === strong) last.text += value
    else out.push(strong ? { text: value, bold: true } : { text: value })
  }
  let from = 0
  for (const match of text.matchAll(MARKS)) {
    add(text.slice(from, match.index), bold)
    from = match.index + match[0].length
    const { code, name, stars, strong, star, italic, struck } = match.groups ?? {}
    if (code !== undefined) {
      add(code, bold)
      continue
    }
    // Slack's fields come in as "Queued***Commit***": the name of the next one is glued to the value.
    if (stars === '***' && /[\p{L}\p{N}]$/u.test(out.at(-1)?.text ?? '')) add(' ', bold)
    marks(name ?? strong ?? star ?? italic ?? struck ?? '', bold || !!strong || !!star, out)
    if (stars === '***' && /^[\p{L}\p{N}]/u.test(text.slice(from))) add(' ', bold)
  }
  add(text.slice(from), bold)
}

/** One line of the message without the signs in front of it, or nothing for a line that is only a sign. */
function bare(line: string): string {
  const text = line.replace(/^\s*(?:>\s?)+/, '').trim()
  if (/^(?:```\w*|[-|:\s]*-{3}[-|:\s]*)$/.test(text)) return ''
  if (/^\|.*\|$/.test(text))
    return text
      .slice(1, -1)
      .split('|')
      .map((c) => c.trim())
      .join(' · ')
  return text.replace(/^#{1,6}\s+/, '').replace(/^\*\s+/, '• ')
}

/**
 * A message as one line for a list. The text of a message has the signs of its formatting, such as
 * **bold** and [name](address): bold becomes bold and the other signs go.
 */
export function oneLine(message: string): Part[] {
  const flat = message.replace(/\s+/g, ' ').trim()
  // What the core says itself, such as "Photo", has a translation as a whole.
  const said = tcore(flat)
  if (said !== flat) return [{ text: displayName(said) }]
  const text = message.slice(0, LONGEST).split('\n').map(bare).filter(Boolean).join(' ')
  const out: Part[] = []
  marks(displayName(text.replace(/\s+/g, ' ')), false, out)
  return out
}

/** The same without bold, for a line that is only text. */
export const oneLineText = (message: string): string =>
  oneLine(message)
    .map((part) => part.text)
    .join('')
