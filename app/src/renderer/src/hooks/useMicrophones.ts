import { useEffect, useState } from 'react'
import { microphones, type Microphone } from '@/lib/micChoice'

/** The microphones that are connected, also when one comes or goes. */
export function useMicrophones(): Microphone[] {
  const [list, setList] = useState<Microphone[]>([])
  useEffect(() => {
    let live = true
    const read = (): void => void microphones().then((found) => live && setList(found))
    read()
    const devices = navigator.mediaDevices as MediaDevices | undefined
    devices?.addEventListener('devicechange', read)
    return () => {
      live = false
      devices?.removeEventListener('devicechange', read)
    }
  }, [])
  return list
}
