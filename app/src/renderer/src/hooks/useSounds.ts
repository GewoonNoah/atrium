import { useEffect, useSyncExternalStore } from 'react'
import { isOwnSoundId, loadOwnSounds, onOwnSounds, ownSounds } from '@/lib/ownSounds'
import { SOUNDS, type SoundId } from '@/lib/sound'

/** The sounds to choose from. `chosen` is in it too when it is one that only another device has. */
export function useSounds(chosen?: SoundId | ''): { id: SoundId; label: string }[] {
  const own = useSyncExternalStore(onOwnSounds, ownSounds)
  useEffect(() => void loadOwnSounds(), [])
  const all = [
    ...SOUNDS.filter((s) => s.id !== 'none'),
    ...own.map((s) => ({ id: s.id, label: s.name })),
  ]
  if (isOwnSoundId(chosen) && !own.some((s) => s.id === chosen))
    all.push({ id: chosen, label: 'Not on this device' })
  return [...all, ...SOUNDS.filter((s) => s.id === 'none')]
}
