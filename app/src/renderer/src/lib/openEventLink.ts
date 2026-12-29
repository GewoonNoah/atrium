import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'

export const isEventLink = (link: string): boolean => link.startsWith('event:')

/** Opens the event of a notification that was pressed. */
export async function openEventLink(link: string): Promise<void> {
  const id = link.slice('event:'.length)
  const known = Object.values(useCalendar.getState().months)
    .flat()
    .find((e) => e.id === id)
  try {
    const event = known ?? (await getClient().calendar.event(id))
    useStore.getState().openDialog({ type: 'calendar-event', event })
  } catch {
    useStore.getState().showToast('This event is not in your calendar any more')
  }
}
