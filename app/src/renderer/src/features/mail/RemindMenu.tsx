import { BellOff, BellRing, CalendarClock } from 'lucide-react'
import type { ReactNode } from 'react'
import { Tick } from '@/components/Tick'
import { Popover } from '@/components/Popover'
import { REMIND_DAYS, askRemind } from './later'

export const afterDays = (days: number): string =>
  days === 1
    ? 'After 1 day'
    : days === 7
      ? 'After a week'
      : days === 14
        ? 'After two weeks'
        : `After ${days} days`

/** After how many days to say that nobody answered. */
export function RemindMenu({
  days,
  label,
  side,
  children,
  onPick,
}: {
  days?: number
  label: string
  side?: 'top' | 'bottom'
  children?: ReactNode
  /** 0 is not at all. */
  onPick: (days: number) => void
}) {
  return (
    <Popover
      label={label}
      side={side}
      align={side === 'top' ? 'start' : 'end'}
      className="mail-remind"
      trigger={(p) => (
        <button
          type="button"
          className={children ? 'btn quiet mail-remind-on' : 'icon-btn'}
          aria-label={label}
          title={label}
          {...p}
        >
          <BellRing size={children ? 15 : 17} aria-hidden="true" /> {children}
        </button>
      )}
    >
      {(close) => <RemindChoices days={days} close={close} onPick={onPick} />}
    </Popover>
  )
}

/** The days to choose from. */
export function RemindChoices({
  days,
  close,
  onPick,
}: {
  days?: number
  close: () => void
  /** 0 is not at all. */
  onPick: (days: number) => void
}) {
  const pick = (n: number): void => {
    close()
    onPick(n)
  }
  return (
    <>
      <span className="menu-note">When nobody answers</span>
      {REMIND_DAYS.map((n) => (
        <button
          key={n}
          type="button"
          className="menu-item"
          aria-pressed={days === n}
          onClick={() => pick(n)}
        >
          <BellRing size={15} aria-hidden="true" /> {afterDays(n)}
          <Tick />
        </button>
      ))}
      <button
        type="button"
        className="menu-item"
        onClick={() => {
          close()
          askRemind(onPick)
        }}
      >
        <CalendarClock size={15} aria-hidden="true" /> Choose a day…
      </button>
      {!!days && (
        <button type="button" className="menu-item" onClick={() => pick(0)}>
          <BellOff size={15} aria-hidden="true" /> Do not remind me
          <Tick />
        </button>
      )}
    </>
  )
}
