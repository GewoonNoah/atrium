import { useState } from 'react'
import type { MailPicture } from '@/api/mail'
import { getClient } from '@/api/session'
import { logoOf } from '@/lib/calendarSources'
import { useCalendar } from '@/store/calendar'
import { Buttons, closeDialog, Modal, useAction } from '../dialogs/kit'
import { LogoField } from '../mail/LogoField'
import { CalendarMark } from './CalendarMark'

/** The logo of the account that a calendar comes from. */
export function LogoDialog({ calendarId, name }: { calendarId: string; name: string }) {
  const calendar = useCalendar((s) => s.overview?.calendars.find((c) => c.id === calendarId))
  const logos = useCalendar((s) => s.overview?.logos)
  // The new picture; null takes the logo away, undefined leaves it.
  const [picture, setPicture] = useState<MailPicture | null>()
  const { busy, error, run } = useAction()
  if (!calendar) return null
  const now = logoOf(logos, calendar.account_id, calendar.group)
  // The one for dark themes is made when it is saved.
  const chosen = picture && {
    account_id: calendar.account_id,
    logo: `data:${picture.type};base64,${picture.data}`,
  }
  const shown = picture === undefined ? now : (chosen ?? undefined)

  const save = (): void =>
    void run(async () => {
      if (picture !== undefined) {
        await getClient().calendar.setLogo(calendarId, picture?.data ?? '')
        await useCalendar.getState().load()
      }
      closeDialog()
    }, 'Could not save this. Try again.')

  return (
    <Modal
      label={`Logo of ${name}`}
      title={`Logo of ${name}`}
      width={440}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={<Buttons onClose={closeDialog} label="Save" busyLabel="Saving…" busy={busy} />}
    >
      <LogoField
        mark={<CalendarMark calendar={calendar} logo={shown} />}
        has={!!shown}
        busy={busy}
        run={run}
        onChange={setPicture}
      />
    </Modal>
  )
}
