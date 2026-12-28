/**
 * How many lines a text takes in this width. A word that is too long goes on on the next line.
 * `widthOf` measures a piece of it.
 */
export function linesIn(text: string, width: number, widthOf: (text: string) => number): number {
  const space = widthOf(' ')
  let lines = 1
  let used = 0
  // A line can end after a hyphen as well.
  for (const word of text.trim().split(/\s+/)) {
    const pieces = word.split(/(?<=-)(?=.)/)
    pieces.forEach((piece, i) => {
      const long = widthOf(piece)
      const before = used > 0 && i === 0 ? space : 0
      if (used + before + long <= width) {
        used += before + long
        return
      }
      if (used > 0) lines += 1
      // Cut words leave some room at the end of a line, for the hyphen.
      const cut = long > width ? Math.ceil(long / (width * 0.85)) : 1
      lines += cut - 1
      used = cut > 1 ? long - (cut - 1) * width * 0.85 : long
    })
  }
  return lines
}
