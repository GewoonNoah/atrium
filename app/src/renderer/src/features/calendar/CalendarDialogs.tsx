import { useStore } from '@/store'
import { Dialog } from '@/components/Dialog'
import { closeDialog } from '../dialogs/kit'
import { SampleOnly } from '../Sample'
import { AddCalendar } from './AddCalendar'
import { EditEvent } from './EditEvent'
import { EventDialog } from './EventDialog'
import { FreeTimeDialog } from './FreeTimeDialog'
import { LogoDialog } from './LogoDialog'
import { MailboxesDialog } from './MailboxesDialog'

/** The dialogs of the calendar, opened with `openDialog` like all others. */
export function CalendarDialogs() {
  const dialog = useStore((s) => (s.dialog?.type.startsWith('calendar-') ? s.dialog : null))
  const sample = useStore((s) => s.sample)
  switch (dialog?.type) {
    case 'calendar-event':
      return <EventDialog key={dialog.event.id} event={dialog.event} />
    case 'calendar-edit':
      return (
        <EditEvent
          event={dialog.event}
          start={dialog.start}
          source={dialog.source}
          series={dialog.series}
        />
      )
    case 'calendar-free':
      return <FreeTimeDialog />
    case 'calendar-add':
      if (sample)
        return (
          <Dialog label="Connect a calendar" width={420} onClose={closeDialog}>
            <SampleOnly />
          </Dialog>
        )
      return <AddCalendar account={dialog.account} ask={dialog.ask} offer={dialog.offer} />
    case 'calendar-mail':
      return <MailboxesDialog accountId={dialog.accountId} />
    case 'calendar-logo':
      return <LogoDialog calendarId={dialog.calendarId} name={dialog.name} />
    default:
      return null
  }
}
