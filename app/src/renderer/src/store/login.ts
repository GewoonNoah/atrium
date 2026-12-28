import { getClient } from '@/api/session'
import type { LoginStep } from '@/api/types'
import type { Get, Set } from './slice'
import type { Actions, LoginState } from './types'

type LoginActions = Pick<
  Actions,
  'startLogin' | 'submitLogin' | 'followLogin' | 'cancelLogin' | 'finishLogin'
>

const idle: LoginState = { step: null, network: null, busy: false, error: null }

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong'
}

export function createLoginActions(set: Set, get: Get): LoginActions {
  const setStep = (step: LoginStep): void =>
    set((s) => ({ login: { ...s.login, step, busy: false, error: null } }))

  return {
    async startLogin(network, flowId, accountId, aside) {
      set({
        login: {
          step: null,
          network,
          extra: accountId ? { accountId, flowId } : undefined,
          busy: true,
          error: null,
        },
      })
      try {
        setStep(await getClient().startLogin(network, flowId, accountId, aside))
      } catch (error) {
        set((s) => ({ login: { ...s.login, busy: false, error: message(error) } }))
      }
    },

    async submitLogin(body) {
      const step = get().login.step
      if (!step) return
      set((s) => ({ login: { ...s.login, busy: true, error: null } }))
      try {
        setStep(await getClient().submitLogin(step.login_id, { step_id: step.step_id, ...body }))
      } catch (error) {
        set((s) => ({ login: { ...s.login, busy: false, error: message(error) } }))
      }
    },

    /** Long-polls a display_and_wait step (QR codes) until it changes or `signal` aborts. */
    async followLogin(signal) {
      let failures = 0
      while (!signal.aborted) {
        const step = get().login.step
        // A failed display step carries step.error and no display: polling it again would only spin.
        if (!step || step.type !== 'display_and_wait' || step.error) return
        try {
          const next = await getClient().waitLogin(step.login_id, step.step_id, signal)
          const current = get().login.step
          if (signal.aborted || current?.login_id !== step.login_id) return
          if (next.error) {
            setStep(next)
            return
          }
          const recovered = failures > 0
          failures = 0
          if (
            recovered ||
            next.step_id !== current.step_id ||
            next.type !== current.type ||
            next.display?.data !== current.display?.data
          )
            setStep(next)
        } catch (error) {
          if (signal.aborted) return
          if (++failures >= 5) {
            // Nobody follows the code any more: the step itself failed, so there is a way to start again.
            if (get().login.step?.login_id === step.login_id)
              setStep({ ...step, error: message(error) })
            return
          }
          set((s) => ({ login: { ...s.login, error: message(error) } }))
          await new Promise((resolve) => setTimeout(resolve, 3000))
        }
      }
    },

    async cancelLogin() {
      const step = get().login.step
      set({ login: idle })
      if (step)
        await getClient()
          .cancelLogin(step.login_id)
          .catch(() => undefined)
    },

    async finishLogin() {
      set({ login: idle, view: 'inbox' })
      await get().loadAll()
    },
  }
}
