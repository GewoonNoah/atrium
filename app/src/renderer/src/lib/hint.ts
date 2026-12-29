/** A sentence ends after a word of at least two letters, so "z. B." and "p. ex." do not count. */
const END = /(?<=[\p{L}\p{N}”»“"')]{2}[.!?][”“"')]?) +/u

/** The first sentence of an explanation, and what comes after it. Works in every language. */
export function splitHint(text: string): [first: string, rest: string] {
  const at = END.exec(text)
  return at ? [text.slice(0, at.index), text.slice(at.index + at[0].length)] : [text, '']
}
