export type TextSegment =
  { type: 'text'; value: string } | { type: 'link'; value: string; href: string }

/** Endings that make a link of an address without "https://" or "www.", such as infaris.app. */
const ENDINGS =
  'com|net|org|edu|gov|info|biz|app|dev|io|ai|co|tv|gg|fm|xyz|online|cloud|website|' +
  'nl|be|de|eu|fr|es|uk|ie|ch|lu|se|dk|fi|pt|pl|cz|gr|hu|ro|ru|ua|tr|ca|au|nz|jp|cn|kr|hk|sg|br|mx|za|il|ae|' +
  'amsterdam|frl|brussels|vlaanderen|gent|berlin|hamburg|koeln|swiss|paris|london|nyc'
/** These are also words, files or code ("look.at", "run.sh", "user.email"), so they need a path. */
const WORD_ENDINGS =
  'at|it|in|is|me|so|to|no|am|nu|my|us|as|la|do|id|pm|sh|rs|cc|ly|gl|' +
  'site|shop|store|page|link|live|news|blog|team|life|world|space|today|email|events|group|media|tech|design|studio'

// No "i" flag: an ending in capitals is mostly a name, such as ASP.NET.
const URL_PATTERN = new RegExp(
  String.raw`\b(?:[hH][tT][tT][pP][sS]?:\/\/|[wW]{3}\.)[^\s<>"]+` +
    // Not a part of a mail address, a path or a longer name.
    String.raw`|(?<![\p{L}\p{N}@._/\\+-])(?:[\p{L}\p{N}][\p{L}\p{N}-]{0,62}\.)+` +
    String.raw`(?:(?:${ENDINGS})(?![\p{L}\p{N}@_+-]|\.[\p{L}\p{N}])|(?:${WORD_ENDINGS})(?=(?::\d+)?\/))` +
    String.raw`(?::\d+)?(?:[/?#][^\s<>"]*)?`,
  'gu',
)

/**
 * The address without what the sentence put behind it. A bracket at the end belongs to the address
 * when it was opened there: https://en.wikipedia.org/wiki/Mercury_(planet).
 */
function withoutEnd(url: string): string {
  const count = (sign: string): number => url.split(sign).length - 1
  const extra: Record<string, number> = {
    ')': count(')') - count('('),
    ']': count(']') - count('['),
  }
  let end = url.length
  for (; end > 0; end--) {
    const sign = url[end - 1]!
    if (sign in extra) {
      if (extra[sign]! <= 0) break
      extra[sign]!--
    } else if (!/[.,;:!?'’”»…`]/.test(sign)) break
  }
  return url.slice(0, end)
}

/** The address when it is one of a web page. A preview comes from whoever sent it. */
export const webUrl = (url: string): string | null => {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

/** Splits plain text into text and http(s) link segments, also for an address without "https://". */
export function linkify(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  let last = 0
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0
    let url = match[0]
    const trimmed = withoutEnd(url)
    const trailing = url.slice(trimmed.length)
    url = trimmed
    if (start > last) segments.push({ type: 'text', value: text.slice(last, start) })
    segments.push({
      type: 'link',
      value: url,
      href: /^https?:/i.test(url) ? url : `https://${url}`,
    })
    last = start + url.length
    if (trailing) {
      segments.push({ type: 'text', value: trailing })
      last += trailing.length
    }
  }
  if (last < text.length) segments.push({ type: 'text', value: text.slice(last) })
  return segments
}

/**
 * The links in a text that are written in full, with "https://" or "www.". The lists of links have
 * only these, because the core finds their messages that way.
 */
export const fullLinks = (text: string): string[] =>
  linkify(text).flatMap((part) =>
    part.type === 'link' && /^(?:https?:\/\/|www\.)/i.test(part.value) ? [part.href] : [],
  )
