import Today from './mail/pages/Today'

/** Today for chats and mail together, also for somebody without a mailbox. */
export function TodayPage() {
  return (
    <main className="mail on-page today-page">
      <Today />
    </main>
  )
}
