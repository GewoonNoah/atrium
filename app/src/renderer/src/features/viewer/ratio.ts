import { dateLocale } from '@/lib/i18n'

const twoDigits = new Intl.NumberFormat(dateLocale, { maximumFractionDigits: 2 })

/** "4:3", or "1.78:1" when no small numbers say it. */
export function ratioOf(width: number, height: number): string {
  let [a, b] = [width, height]
  while (b) [a, b] = [b, a % b]
  const [w, h] = [width / a, height / a]
  if (Math.max(w, h) <= 21) return `${w}:${h}`
  return width >= height
    ? `${twoDigits.format(width / height)}:1`
    : `1:${twoDigits.format(height / width)}`
}
