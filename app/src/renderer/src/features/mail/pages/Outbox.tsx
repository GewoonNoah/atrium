import { getClient } from '@/api/session'
import { PlannedLine } from './lines'
import { Page, PageState, Section, useMailData } from './kit'

export default function Outbox() {
  const mail = useMailData(() => getClient().mail.outbox())
  const list = mail.data ?? []
  const stuck = list.filter((p) => p.state === 'failed' || p.state === 'unsure')
  const review = list.filter((p) => p.state === 'review')
  const waiting = list.filter((p) => !stuck.includes(p) && !review.includes(p))
  return (
    <Page
      title="Outbox"
      sub="Mail that goes out later. Atrium has to be open at that time; otherwise it goes out at the next start."
    >
      <PageState
        from={mail}
        empty={
          <>
            <h2>Nothing is waiting to go out</h2>
            <p>Use the arrow next to Send to choose a time.</p>
          </>
        }
      />
      {review.length > 0 && (
        <Section title="From your AI agent">
          <ul className="mail-lines">
            {review.map((p) => (
              <PlannedLine key={p.id} p={p} all />
            ))}
          </ul>
        </Section>
      )}
      {stuck.length > 0 && (
        <Section title="Needs you">
          <ul className="mail-lines">
            {stuck.map((p) => (
              <PlannedLine key={p.id} p={p} all />
            ))}
          </ul>
        </Section>
      )}
      {waiting.length > 0 && (
        <Section title="Waiting">
          <ul className="mail-lines">
            {waiting.map((p) => (
              <PlannedLine key={p.id} p={p} all />
            ))}
          </ul>
        </Section>
      )}
    </Page>
  )
}
