import { getClient } from '@/api/session'
import type { AgentRequest } from '@/api/types'
import type { Get, Set } from './slice'
import type { Actions } from './types'

type AgentActions = Pick<
  Actions,
  'loadAgentRequests' | 'agentRequestChanged' | 'acceptAgentLogin' | 'answerAgent' | 'endAgentLogin'
>

const isOpen = (r: AgentRequest): boolean => r.status === 'waiting' || r.status === 'accepted'

/** What AI agents ask for. The core keeps the list; every change arrives as `agent.request`. */
export function createAgentActions(set: Set, get: Get): AgentActions {
  let changes = 0
  return {
    async loadAgentRequests() {
      const before = changes
      const list = await getClient()
        .agentRequests()
        .catch(() => [])
      // Something changed while the list was on its way, so it may be out of date.
      if (changes !== before) return get().loadAgentRequests()
      set({ agentRequests: list })
    },

    agentRequestChanged(request) {
      changes += 1
      set((s) => {
        const others = s.agentRequests.filter((r) => r.id !== request.id)
        return {
          agentRequests: isOpen(request)
            ? [...others, request].sort((a, b) => a.created_at - b.created_at)
            : others,
        }
      })
    },

    /** The person says yes to adding an account: the page or form to sign in opens. */
    async acceptAgentLogin(request) {
      await get().answerAgent(request, 'accepted')
      if (request.action === 'mail_add') return get().openDialog({ type: 'mail-add', ask: request })
      if (request.action === 'calendar_add')
        return get().openDialog({ type: 'calendar-add', ask: request })
      set({ agentLogin: request })
      get().setView(request.action === 'move' ? 'move-accounts' : 'add-account')
    },

    async answerAgent(request, status, accountId) {
      const now = await getClient().answerAgent(request.id, { status, account_id: accountId })
      get().agentRequestChanged(now)
      // A yes to an action does it at once; the question is gone, so a problem is told here. The
      // question about a mail tells it itself.
      if (now.status === 'failed' && now.act)
        get().showToast(now.error || 'That did not work', { tone: 'error' })
      return now
    },

    /** The sign-in page closed. Without a new account that is a "no". */
    endAgentLogin(request) {
      if (get().agentLogin?.id !== request.id) return
      set({ agentLogin: null })
      if (get().agentRequests.some((r) => r.id === request.id))
        void get()
          .answerAgent(request, 'declined')
          .catch(() => undefined)
    },
  }
}
