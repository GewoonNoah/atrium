/** A stretch of a formatted text: plain words, the end of a line, or something else such as a link. */
export type Piece<T> = { text: string } | { end: true } | { node: T }

export interface PipeTable<T> {
  head: Piece<T>[][]
  rows: Piece<T>[][][]
}

/** The line under the names of the columns. */
const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

/** The text of a line, with something that has no bars in the place of a link. */
const written = <T>(line: Piece<T>[]): string =>
  line.map((p) => ('text' in p ? p.text : '\uFFFC')).join('')

const isRule = <T>(line: Piece<T>[]): boolean => {
  const text = written(line)
  return text.includes('|') && RULE.test(text)
}

const isRow = <T>(line: Piece<T>[]): boolean => /^\s*\|.*\|\s*$/s.test(written(line))

/** The cells between the bars. A bar after a backslash belongs to the text. */
function cells<T>(line: Piece<T>[]): Piece<T>[][] {
  const out: Piece<T>[][] = [[]]
  for (const piece of line) {
    if (!('text' in piece)) {
      out.at(-1)?.push(piece)
      continue
    }
    piece.text.split(/(?<!\\)\|/).forEach((part, i) => {
      if (i > 0) out.push([])
      const text = part.replaceAll('\\|', '|')
      if (text.trim()) out.at(-1)?.push({ text })
    })
  }
  // Before the first bar and after the last one is nothing.
  return out.slice(1, -1)
}

/**
 * Finds tables that were written with bars, as in Markdown. Networks without tables, such as Slack in
 * what a bot sends, pass them on as they are. All other lines come back as they were.
 */
export function pipeTables<T>(pieces: Piece<T>[]): (Piece<T> | { table: PipeTable<T> })[] {
  if (!pieces.some((p) => 'text' in p && p.text.includes('|'))) return pieces
  const lines: Piece<T>[][] = [[]]
  for (const piece of pieces) {
    if ('end' in piece) lines.push([])
    else if ('text' in piece)
      piece.text.split('\n').forEach((text, i) => {
        if (i > 0) lines.push([])
        if (text) lines.at(-1)?.push({ text })
      })
    else lines.at(-1)?.push(piece)
  }
  const out: (Piece<T> | { table: PipeTable<T> })[] = []
  let found = false
  // A table is a block: it needs no end of a line before or after it.
  let open = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? []
    const under = lines[i + 1]
    if (under && isRow(line) && isRule(under)) {
      const head = cells(line)
      const rows: Piece<T>[][][] = []
      for (i += 2; i < lines.length && isRow(lines[i] ?? []); i++) {
        const row = cells(lines[i] ?? [])
        rows.push(head.map((_, at) => row[at] ?? []))
      }
      i--
      out.push({ table: { head, rows } })
      found = true
      open = false
      continue
    }
    if (open) out.push({ end: true })
    out.push(...line)
    open = true
  }
  return found ? out : pieces
}
