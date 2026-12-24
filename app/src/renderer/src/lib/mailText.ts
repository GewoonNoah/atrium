/**
 * Where the parts of a mail that is being written are: your own words, the signature, and the old
 * mail below it. The text is one field, so they are found by what they look like.
 */

/** A line that ends with a colon above a quote, or the line above a forwarded mail. */
const QUOTE = /\n\n(?:[^\n>][^\n]*:\n>|-{5,}[^\n]*-{5,}\n)/

/** Where the old mail starts, or the end of the text without one. */
export const quoteStart = (text: string): number => QUOTE.exec(text)?.index ?? text.length

const block = (signature: string): string => (signature.trim() ? `\n\n${signature.trimEnd()}` : '')

/** Puts a signature below your own words and above the old mail. */
export function addSignature(text: string, signature: string): string {
  const at = quoteStart(text)
  return text.slice(0, at) + block(signature) + text.slice(at)
}

/** Another signature in the place of the one that is there. One that was changed by hand stays. */
export function swapSignature(text: string, old: string, next: string): string | null {
  if (!old.trim()) return addSignature(text, next)
  const at = text.lastIndexOf(block(old), quoteStart(text))
  return at < 0 ? null : text.slice(0, at) + block(next) + text.slice(at + block(old).length)
}

/** Whether the signature is in the text as it was put there. */
export const hasSignature = (text: string, signature: string): boolean =>
  !!signature.trim() && text.lastIndexOf(block(signature), quoteStart(text)) >= 0

/** Your own words: everything above the signature and the old mail. */
export function ownWords(text: string, signature = ''): { words: string; rest: string } {
  const quote = quoteStart(text)
  const sign = signature.trim() ? text.lastIndexOf(block(signature), quote) : -1
  const end = sign >= 0 ? sign : quote
  return { words: text.slice(0, end).trim(), rest: text.slice(end) }
}

const CODE_WORDS =
  /\b(code|pin|otp|2fa|passcode)\b|verif|inlog|sign.?in|log.?in|beveiligings|toegangs|bevestig/i
const CODE_SHAPE = /\b\d{4,8}\b|\b\d{3}[ -]\d{3}\b|\b[A-Z0-9]{3,5}-[A-Z0-9]{3,5}\b/

/** Whether it is worth asking the core for a sign-in code. It decides; this only saves work. */
export const mayHaveCode = (m: { subject: string; snippet: string }): boolean =>
  CODE_WORDS.test(m.subject) || (CODE_WORDS.test(m.snippet) && CODE_SHAPE.test(m.snippet))

/** What somebody wrote in a mail, without the mail they answered. */
export const ownText = (text: string): string => {
  const own = text.slice(0, Math.max(0, quoteStart(`\n\n${text}`) - 2)).trim()
  return own || text.trim()
}
