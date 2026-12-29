import { CalendarDays } from 'lucide-react'
import { useStore } from '@/store'
import { useCalendar, useCanConnect } from '@/store/calendar'
import { calendarOfNetwork, hasCalendar } from '@/lib/calendarOffer'
import { isWebVersion } from '@/lib/web'

/** Offers the calendar of a chat account that was just connected, such as that of Teams. */
export function NetworkCalendar({ accountId }: { accountId: string }) {
  const account = useStore((s) => s.accounts[accountId])
  const overview = useCalendar((s) => s.overview)
  const canConnect = useCanConnect()
  const offer = account ? calendarOfNetwork(account.network, account.handle) : null
  if (!offer || !overview || hasCalendar(overview, offer)) return null
  // The page of Microsoft comes back to the computer that asked, which a browser cannot catch.
  if (isWebVersion || !canConnect)
    return (
      <p className="fine">
        Your Teams meetings can be in Atrium too: connect your Microsoft calendar in the Atrium app
        on your computer.
      </p>
    )
  return (
    <>
      <p>Your Teams meetings can be in Atrium too. They are in your Microsoft calendar.</p>
      <button
        type="button"
        className="btn"
        onClick={() => useStore.getState().openDialog({ type: 'calendar-add', offer })}
      >
        <CalendarDays size={15} aria-hidden="true" />
        {offer.email ? `Connect the calendar of ${offer.email}` : 'Connect the calendar as well'}
      </button>
    </>
  )
}
