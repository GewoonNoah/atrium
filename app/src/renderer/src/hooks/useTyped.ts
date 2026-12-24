import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { Typed } from '@/api/types'
import { useStore } from '@/store'

const NONE: Typed[] = []

/** Who began to write in these chats and sent nothing, oldest first. Empty while that is off. */
export function useTyped(chatIds: string[]): Typed[] {
  const key = chatIds.join(',')
  const version = useStore((s) =>
    ['', ...chatIds].reduce((n, id) => n + (s.typedVersions[id] ?? 0), 0),
  )
  const [found, setFound] = useState({ key: '', list: NONE })
  useEffect(() => {
    let live = true
    const ids = key.split(',').filter(Boolean)
    Promise.all(ids.map((id) => getClient().typed(id)))
      .then((lists) => {
        const list = lists.flat().sort((a, b) => a.to - b.to)
        if (live) setFound({ key, list: list.length > 0 ? list : NONE })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [key, version])
  return found.key === key ? found.list : NONE
}
