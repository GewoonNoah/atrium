/** A piece of two versions of a text: in both, only in the old one or only in the new one. */
export interface Piece {
  kind: 'same' | 'gone' | 'new'
  text: string
}

/** Above this many comparisons a long text would hold up the window. */
const MOST = 4_000_000
/** With less than this in common, loose words that happen to be in both only make it harder to read. */
const ALIKE = 0.35
/** What stayed between two changes, with its spaces, and is too short to stand on its own. */
const SHORT = 4

const words = (text: string): string[] =>
  [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].map((s) => s.segment)

const letters = (text: string): number => text.replace(/[^\p{L}\p{N}]/gu, '').length

/** One change between two pieces that stayed. */
interface Step {
  gone: string
  fresh: string
  same: string
}

const size = (step: Step): number => Math.max(step.gone.length, step.fresh.length)

/** Pairs the words that stayed, in order, as many as possible. */
function compare(a: string[], b: string[]): Step[] {
  const steps: Step[] = [{ gone: '', fresh: '', same: '' }]
  const last = (): Step => steps[steps.length - 1]!
  const change = (): Step => {
    if (last().same) steps.push({ gone: '', fresh: '', same: '' })
    return last()
  }

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let end = 0
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end += 1
  last().same = a.slice(0, start).join('')

  const from = a.slice(start, a.length - end)
  const to = b.slice(start, b.length - end)
  let i = 0
  let j = 0
  if (from.length * to.length <= MOST) {
    // most[i][j]: how many words the rest of both, from i and from j, can share.
    const wide = to.length + 1
    const most = new Uint32Array((from.length + 1) * wide)
    for (let x = from.length - 1; x >= 0; x -= 1)
      for (let y = to.length - 1; y >= 0; y -= 1)
        most[x * wide + y] =
          from[x] === to[y]
            ? most[(x + 1) * wide + y + 1]! + 1
            : Math.max(most[(x + 1) * wide + y]!, most[x * wide + y + 1]!)
    while (i < from.length && j < to.length) {
      if (from[i] === to[j]) {
        last().same += from[i]
        i += 1
        j += 1
      } else if (most[(i + 1) * wide + j]! >= most[i * wide + j + 1]!) {
        change().gone += from[i]
        i += 1
      } else {
        change().fresh += to[j]
        j += 1
      }
    }
  }
  if (i < from.length) change().gone += from.slice(i).join('')
  if (j < to.length) change().fresh += to.slice(j).join('')
  if (end) last().same += a.slice(a.length - end).join('')
  return steps
}

/** What changed between two versions of a text, word by word. */
export function textDiff(before: string, after: string): Piece[] {
  if (before === after) return before ? [{ kind: 'same', text: before }] : []

  const steps: Step[] = []
  for (const step of compare(words(before), words(after))) {
    const last = steps[steps.length - 1]
    // A space, a colon or a short word between two changes: together they read as one.
    if (
      last &&
      last.same.length <= SHORT &&
      last.same.length <= Math.min(size(last), size(step)) &&
      !last.same.includes('\n') &&
      last.gone + step.gone &&
      last.fresh + step.fresh
    ) {
      last.gone += last.same + step.gone
      last.fresh += last.same + step.fresh
      last.same = step.same
    } else steps.push({ ...step })
  }

  const changes = steps.filter((s) => s.gone || s.fresh).length
  const shared = letters(steps.map((s) => s.same).join(''))
  const pieces: Piece[] =
    changes > 1 && shared < ALIKE * Math.min(letters(before), letters(after))
      ? [
          { kind: 'gone', text: before },
          { kind: 'new', text: after },
        ]
      : steps.flatMap((s) => [
          { kind: 'gone' as const, text: s.gone },
          { kind: 'new' as const, text: s.fresh },
          { kind: 'same' as const, text: s.same },
        ])
  return pieces.filter((p) => p.text)
}
