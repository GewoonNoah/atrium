import type { ShareSource } from '../../shared/ipc'

/** Whether the system has its own list of screens and windows, which then is the only way. */
export function systemAsks(
  platform: string,
  release: string,
  env: Record<string, string | undefined>,
): boolean {
  // Chromium looks at both as well before it asks the system.
  if (platform === 'linux')
    return !!env.XDG_SESSION_TYPE?.startsWith('wayland') && !!env.WAYLAND_DISPLAY
  // Darwin 24 is macOS 15.
  return platform === 'darwin' && Number.parseInt(release, 10) >= 24
}

interface Found {
  id: string
  name: string
  thumbnail: { isEmpty(): boolean; toDataURL(): string }
}

/** The list for the window: screens first, and no windows without a name. */
export function sourcesOf(found: Found[]): ShareSource[] {
  const list = found.map(({ id, name, thumbnail }): ShareSource => ({
    id,
    kind: id.startsWith('screen:') ? 'screen' : 'window',
    name: name.trim(),
    picture: thumbnail.isEmpty() ? '' : thumbnail.toDataURL(),
  }))
  return [
    ...list.filter((s) => s.kind === 'screen'),
    ...list.filter((s) => s.kind === 'window' && s.name),
  ]
}
