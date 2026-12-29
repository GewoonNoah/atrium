import { useState } from 'react'
import { chooseMic, chosenMic, type Microphone } from '@/lib/micChoice'

/** Chooses the microphone for voice messages, calls and hands-free. */
export function MicSelect({
  list,
  className = '',
  onChange,
}: {
  list: Microphone[]
  className?: string
  onChange?: () => void
}) {
  const [chosen, setChosen] = useState(chosenMic)
  return (
    <select
      className={`input ${className}`}
      aria-label="Microphone"
      // One that is not connected now: the one of the system is used until it is back.
      value={list.some((m) => m.id === chosen) ? chosen : ''}
      onChange={(e) => {
        chooseMic(e.target.value)
        setChosen(e.target.value)
        onChange?.()
      }}
    >
      <option value="">The same as my computer</option>
      {list.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  )
}
