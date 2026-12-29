import { CalendarDays } from 'lucide-react'
import type { CSSProperties } from 'react'
import type { Calendar, CalendarLogo } from '@/api/calendar'
import { LogoPicture } from '../mail/BoxMark'
import { useCalendarColor } from './colors'

const SIZE = 36

/** As the mark of a mailbox: the logo that you chose, or an icon in the colour of a calendar of the account. */
export function CalendarMark({ calendar, logo }: { calendar?: Calendar; logo?: CalendarLogo }) {
  const color = useCalendarColor(calendar)
  if (logo) return <LogoPicture logo={logo.logo} dark={logo.logo_dark} size={SIZE} />
  return (
    <span
      className="box-mark"
      style={{ width: SIZE, height: SIZE, ...(color && { '--account': color }) } as CSSProperties}
      aria-hidden="true"
    >
      <CalendarDays size={17} />
    </span>
  )
}
