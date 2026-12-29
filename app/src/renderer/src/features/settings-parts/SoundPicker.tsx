import { Play, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { useSounds } from '@/hooks/useSounds'
import {
  addOwnSound,
  keepOwnSound,
  ownSounds,
  removeOwnSound,
  type OwnSound,
  type OwnSoundId,
} from '@/lib/ownSounds'
import { playSound } from '@/lib/sound'
import { useStore } from '@/store'

const failed = (error: unknown): void =>
  useStore
    .getState()
    .showToast(error instanceof Error ? error.message : String(error), { tone: 'error' })

/** The sound for new messages: one of Atrium, or a file of your own. */
export function SoundPicker() {
  const chosen = useStore((s) => s.prefs.sound)
  const sounds = useSounds(chosen)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const { setPref } = useStore.getState()
  const current = ownSounds().find((s) => s.id === chosen)

  const add = async (files: File[]): Promise<void> => {
    setBusy(true)
    let last: OwnSoundId | null = null
    // One that cannot be read does not stop the others.
    for (const file of files) {
      try {
        last = await addOwnSound(file)
      } catch (error) {
        failed(error)
      }
    }
    if (last) {
      setPref('sound', last)
      playSound(last)
    }
    setBusy(false)
  }

  const remove = async (sound: OwnSound): Promise<void> => {
    const { prefs, setChatPref, showToast } = useStore.getState()
    const chats = Object.keys(prefs.chats).filter((key) => prefs.chats[key]?.sound === sound.id)
    setPref('sound', 'soft')
    for (const key of chats) setChatPref(key, { sound: undefined })
    await removeOwnSound(sound.id)
    const back = async (): Promise<void> => {
      await keepOwnSound(sound)
      setPref('sound', sound.id)
      for (const key of chats) setChatPref(key, { sound: sound.id })
    }
    showToast('Sound removed.', { undo: () => void back().catch(failed) })
  }

  return (
    <>
      <div className="sounds" role="radiogroup" aria-label="Sound">
        {sounds.map((s) => (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={chosen === s.id}
            onClick={() => {
              setPref('sound', s.id)
              playSound(s.id)
            }}
          >
            {s.id !== 'none' && <Play size={12} aria-hidden="true" />}
            <span className="truncate">{s.label}</span>
          </button>
        ))}
      </div>
      <div className="sound-buttons">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Plus size={14} aria-hidden="true" /> Add your own sound
        </button>
        {current && (
          <button type="button" className="btn" onClick={() => void remove(current)}>
            <Trash2 size={14} aria-hidden="true" /> Remove this sound
          </button>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac"
        multiple
        hidden
        onChange={(e) => {
          void add([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    </>
  )
}
