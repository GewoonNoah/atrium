import { win32 } from 'node:path'

const same = (a: string, b: string): boolean =>
  win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase()

/**
 * The icon that a shortcut to Atrium has to get, or null to leave it. Only its own icon and one that
 * Atrium made (in `dir`) are replaced: somebody can have given the shortcut another one in Windows.
 */
export function shortcutIcon(
  link: { target: string; icon?: string; iconIndex?: number },
  exe: string,
  dir: string,
  wanted: string | null,
): { icon: string; iconIndex: number } | null {
  if (!link.target || !same(link.target, exe)) return null
  const now = link.icon || exe
  if (!same(now, exe) && !same(win32.dirname(now), dir)) return null
  const next = wanted ?? exe
  return same(now, next) ? null : { icon: next, iconIndex: 0 }
}
