import { useMemo } from 'react'
import { calendarLookOf, type CalendarLook } from '@/lib/calendarLook'
import { useStore } from '@/store'

export function useCalendarLook(): CalendarLook {
  const prefs = useStore((s) => s.prefs)
  return useMemo(() => calendarLookOf(prefs), [prefs])
}
