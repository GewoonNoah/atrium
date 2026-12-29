import { useEffect } from 'react'
import type { CalendarItem } from '@/api/calendar'
import { monthsOf, shownItems } from '@/lib/agenda'
import { calendarLookOf } from '@/lib/calendarLook'
import { alertKey, dueAlerts } from '@/lib/eventAlerts'
import { ownAddresses } from '@/lib/eventPeople'
import { busyPlace, showNotice } from '@/lib/front'
import { copiesOf, mergeEvents } from '@/lib/mergeEvents'
import { notify } from '@/lib/notify'
import { isQuiet } from '@/lib/prefs'
import { eventsArePushed, wasShown } from '@/lib/shown'
import { playSound } from '@/lib/sound'
import { formatClock } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { titleOf, untilText } from './text'

/** Not the clock of the page (useNow): that stands still while the window is in the tray. */
const LOOK_MS = 15_000
const HOUR = 3_600_000
const TOLD_KEY = 'atrium.calendarTold'
const MOST = 100

function toldBefore(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(TOLD_KEY) ?? '[]') as unknown
    return Array.isArray(list) ? list.map(String) : []
  } catch {
    return []
  }
}

function tell(e: CalendarItem, now: number): void {
  const { prefs } = useStore.getState()
  const until = untilText(e.start, now)
  const title = prefs.notificationPreview ? titleOf(e) : 'An event in your calendar'
  const body = [
    until === 'now' ? 'Starts now' : `${formatClock(e.start)}, ${until}`,
    prefs.notificationPreview && e.place,
  ]
    .filter(Boolean)
    .join(' · ')
  const link = `event:${e.id}`
  const place = busyPlace()
  if (place) {
    showNotice(place, { title, body, chatId: link, tag: link, join: e.link })
    wasShown(copiesOf(e).map((copy) => `event:${copy.id}`))
  } else if (!isWebVersion)
    notify({ title, body, chatId: link, tag: link }, 'An event is about to start')
  else void tellBrowser(title, body, link)
}

/** A page in the background: the browser shows it when notifications are allowed there. */
async function tellBrowser(title: string, body: string, link: string): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  if (await eventsArePushed()) return
  const registration = await navigator.serviceWorker?.getRegistration()
  await registration?.showNotification(title, {
    body,
    tag: link,
    data: { event: link },
  })
}

/** Tells a while before that an event begins. Only the main window has this. */
export function EventAlerts(): null {
  const on = useCalendar((s) => !!s.overview?.calendars.length)
  useEffect(() => {
    if (!on) return
    let told = toldBefore()
    const look = (): void => {
      const { prefs } = useStore.getState()
      const now = Date.now()
      if (isQuiet(prefs, now)) return
      const { months, waiting, overview, peek } = useCalendar.getState()
      // In an app that is open for weeks a new month can begin that nobody looked at.
      for (const key of monthsOf(now, now + 2 * HOUR)) if (!(key in months)) peek(now + 2 * HOUR)
      const events = mergeEvents(
        shownItems(months, waiting, overview?.calendars ?? [], now - HOUR, now + 2 * HOUR),
        prefs.calendarMerged,
      )
      const own = ownAddresses(
        overview?.accounts ?? [],
        overview?.calendars ?? [],
        useStore.getState().mail.boxes,
      )
      const due = dueAlerts(events, calendarLookOf(prefs).alert, now, new Set(told), own)
      if (due.length === 0) return
      told = [...told, ...due.map(alertKey)].slice(-MOST)
      localStorage.setItem(TOLD_KEY, JSON.stringify(told))
      for (const e of due) tell(e, now)
      playSound(prefs.sound)
    }
    look()
    const timer = setInterval(look, LOOK_MS)
    return () => clearInterval(timer)
  }, [on])
  return null
}
