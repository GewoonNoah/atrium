import { ALL_INBOXES } from '@/lib/mail'
import { useStore } from '@/store'

/** The whole list in the mail page, with what the servers find too. */
export function searchAllMail(q: string): void {
  const s = useStore.getState()
  s.openMail(ALL_INBOXES)
  s.closeMessageMail()
  s.setMailFilter('all')
  s.setMailSearch(q)
  void s.searchMailServers()
}
