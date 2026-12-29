/** The parts of speech recognition that need no model, so they can be tested. */

export const SAMPLE_RATE = 16_000
/**
 * How long each part is, in seconds. The first ones are short, so there is something to read at
 * once. Longer parts are heard better, but the memory of the model grows with the square of that.
 */
const PARTS = [
  [4, 8],
  [8, 16],
  [20, 30],
] as const
/** A rest that is only this much longer than a part is not cut. */
const STRETCH = 1.5
const LONGEST = 30
const WINDOW = SAMPLE_RATE / 10

/** Cuts a long recording where it is most quiet, so no word is cut in two. */
export function splitAtSilence(samples: Float32Array): Float32Array[] {
  const parts: Float32Array[] = []
  let from = 0
  for (;;) {
    const [min, max] = PARTS[Math.min(parts.length, PARTS.length - 1)]!
    if (samples.length - from <= Math.min(max * STRETCH, LONGEST) * SAMPLE_RATE) break
    const end = from + max * SAMPLE_RATE
    let cut = end
    let quietest = Infinity
    for (let at = from + min * SAMPLE_RATE; at + WINDOW <= end; at += WINDOW) {
      let loud = 0
      for (let i = at; i < at + WINDOW; i++) loud += samples[i]! * samples[i]!
      if (loud < quietest) {
        quietest = loud
        cut = at + WINDOW / 2
      }
    }
    parts.push(samples.subarray(from, cut))
    from = cut
  }
  parts.push(samples.subarray(from))
  return parts
}

/** One piece of a word per line, followed by its number. The last one means "nothing here". */
export const parseVocab = (file: string): string[] =>
  file
    .trimEnd()
    .split('\n')
    .map((line) => line.slice(0, line.lastIndexOf(' ')))

/** The pieces with letters of another alphabet than ours. */
export const notLatin = (vocab: string[]): number[] =>
  vocab.flatMap((piece, i) => (/(?!\p{Script=Latin})\p{L}/u.test(piece) ? [i] : []))

export const joinPieces = (pieces: string[]): string =>
  pieces
    .filter((piece) => !/^<.*>$/.test(piece))
    .join('')
    .replaceAll('▁', ' ')
    .trim()

/** Which piece comes next at a moment in the recording, and how many moments to go on. */
export interface Step<S> {
  scores: Float32Array
  state: S
}

/** Changes the scores a little, for what is likely to be said after the pieces up to now. */
export type Lean = (scores: Float32Array, found: number[]) => void

/** More pieces than this in one moment is the model repeating itself. */
const MAX_PER_FRAME = 10

/**
 * Walks through a recording with a transducer model (TDT): the first `blank + 1` scores are for the
 * pieces, the rest for how far to go on.
 */
export async function walk<S>(
  frames: number,
  blank: number,
  start: S,
  next: (frame: number, last: number, state: S) => Promise<Step<S>>,
  lean?: Lean,
): Promise<number[]> {
  const found: number[] = []
  let state = start
  let last = blank
  let here = 0
  for (let frame = 0; frame < frames;) {
    const step = await next(frame, last, state)
    lean?.(step.scores, found)
    const piece = highest(step.scores, 0, blank + 1)
    let ahead = highest(step.scores, blank + 1, step.scores.length)
    if (piece !== blank) {
      found.push(piece)
      last = piece
      state = step.state
      here += 1
    }
    if (ahead === 0 && (piece === blank || here >= MAX_PER_FRAME)) ahead = 1
    if (ahead > 0) here = 0
    frame += ahead
  }
  return found
}

/** How much a piece gains that starts a name, and one that goes on with it. */
const START = 1
const GO_ON = 4

/**
 * Helps the model with names: it never saw most of them, and writes a word it knows instead. A piece
 * that fits in one of the names gains a little, so it wins when the model was in doubt anyway.
 */
export function leanTo(names: string[], vocab: string[], start = START, goOn = GO_ON): Lean {
  // The "van" and "de" of a name are no help: they make every other word with a v or a d less likely.
  const words = [...new Set(names.flatMap((n) => n.split(/[\s-]+/)))].filter(
    (w) => w.length > 2 && /^\p{Lu}/u.test(w),
  )
  return lean(words, vocab, start, goOn)
}

/** What people say to hands-free. One word alone gives the model little to go on. */
const COMMANDS =
  'nee stop klaar volgende verder herhaal annuleer verstuur stuur lees antwoord reageer archiveer verwijder markeer herinner zoek open sluit terug help klopt bedankt berichten appje'
    .split(' ')
    .flatMap((w) => [w, w[0]!.toUpperCase() + w.slice(1)])
const COMMAND_START = 2

/** Helps with what is said to hands-free: its commands, and the names that can be in them. */
export function leanToCommands(names: string[], vocab: string[]): Lean {
  const both = [leanTo(names, vocab), lean(COMMANDS, vocab, COMMAND_START, GO_ON, 2)]
  return (scores, found) => {
    const before = scores.slice()
    const most = scores.slice()
    for (const one of both) {
      scores.set(before)
      one(scores, found)
      for (let i = 0; i < most.length; i++) most[i] = Math.max(most[i]!, scores[i]!)
    }
    scores.set(most)
  }
}

function lean(
  words: string[],
  vocab: string[],
  start: number,
  goOn: number,
  /** A piece of one letter starts too many other words: a “file” would become a “vile”. */
  shortest = 1,
): Lean {
  const starts = new Set<number>()
  const inside: [number, string][] = []
  vocab.forEach((piece, i) => {
    if (piece.startsWith('▁')) {
      const text = piece.slice(1)
      if (text.length >= shortest && words.some((w) => w.startsWith(text))) starts.add(i)
    } else if (/^\p{L}+$/u.test(piece)) inside.push([i, piece])
  })
  const known = new Map<string, number[]>()
  const after = (part: string): number[] => {
    let next = known.get(part)
    if (!next) {
      const rests = words.filter((w) => w.startsWith(part)).map((w) => w.slice(part.length))
      next = inside.filter(([, p]) => rests.some((r) => r.startsWith(p))).map(([i]) => i)
      known.set(part, next)
    }
    return next
  }
  return (scores, found) => {
    for (const i of starts) scores[i]! += start
    let part = ''
    for (let at = found.length - 1; at >= 0; at--) {
      const piece = vocab[found[at]!] ?? ''
      part = piece + part
      if (piece.startsWith('▁')) break
    }
    if (part.startsWith('▁') && part.length > 1) {
      for (const i of after(part.slice(1))) scores[i]! += goOn
    }
  }
}

function highest(scores: Float32Array, from: number, to: number): number {
  let best = from
  for (let i = from + 1; i < to; i++) if (scores[i]! > scores[best]!) best = i
  return best - from
}
