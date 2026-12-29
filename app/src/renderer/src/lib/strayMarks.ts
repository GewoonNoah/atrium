/** Bold that still has its own stars, inside it or with the last one just after it. */
const STARS = /<(strong|b)>\*(?!\s)([^*<>]+)(?<!\s)(?:\*<\/\1>|<\/\1>\*)/g

/** A link whose whole name is between backticks. */
const TICKS = /(<a\s[^<>]*>)`([^`<>]+)`<\/a>/g

/**
 * Takes away signs of Markdown that a network left in its formatted text. Bots in Slack write them in
 * places where Slack does not read them, such as the name of a field: `<strong>*Status*</strong>`.
 */
export const strayMarks = (html: string): string =>
  html.replace(STARS, '<$1>$2</$1>').replace(TICKS, '$1<code>$2</code></a>')
