import type { ReactNode } from 'react'
import { addDays } from '@/lib/time'

/**
 * Days beside each other. For a finger the days before and after them stand ready at both sides
 * (hooks/usePan.ts); those are only to look at.
 */
export function Pages({
  days,
  by,
  children,
}: {
  days: number[]
  /** How many days there are between two pages; 0 is only this one. */
  by: number
  children: (days: number[], here: boolean) => ReactNode
}) {
  const sides = by > 0 ? [-1, 0, 1] : [0]
  return (
    <div className="cal-pages">
      {sides.map((side) => {
        const own = side === 0 ? days : days.map((d) => addDays(d, side * by))
        return (
          <div
            key={own[0]}
            className={side === 0 ? 'cal-days here' : 'cal-days'}
            style={side === 0 ? undefined : { translate: `${side * 100}%` }}
            inert={side !== 0}
          >
            {children(own, side === 0)}
          </div>
        )
      })}
    </div>
  )
}
