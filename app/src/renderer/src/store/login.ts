import { getClient } from '@/api/session'
import type { LoginStep } from '@/api/types'
import { td } from '@/lib/i18n'
import { friendlyError } from '@/lib/loginError'
import { networkInfo } from '@/lib/networks'
import type { Get, Set } from './slice'
import type { Actions, LoginState } from './types'

type LoginActions = Pick<
  Actions,
  | 'startLogin'
  | 'submitLogin'
  | 'followLogin'
  | 'signInOnSite'
  | 'cancelLogin'
  | 'leaveLogin'
  | 'returnToLogin'
  | 'finishLogin'
>

const idle: LoginState = { step: null, network: null, busy: false, error: null }

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong'
}

export function createLoginActions(set: Set, get: Get): LoginActions {
  const setStep = (step: LoginStep): void =>
    set((s) => ({ login: { ...s.login, step, busy: false, error: null } }))
  /** Not when it was cancelled or another one started meanwhile. */
  const isCurrent = (step: LoginStep): boolean => get().login.step?.login_id === step.login_id

  /** The end of a sign-in whose page is closed: nobody sees it there, so it is told here. */
  const settle = async (): Promise<void> => {
    const { step, network, extra, error, away } = get().login
    if (!away || !step || !network) return
    const { name } = networkInfo(get().networks, network)
    const asked = get().agentLogin
    const problem = error ?? step.error
    if (problem) {
      await get().cancelLogin()
      if (asked) get().endAgentLogin(asked)
      const again = (): void => {
        if (!extra) return get().signIn(network)
        void get().startLogin(network, extra.flowId, extra.accountId)
        get().setView('add-account')
      }
      get().showToast(`Could not connect ${name}. ${td(friendlyError(problem, name))}`, {
        tone: 'error',
        action: { label: 'Try again', run: again },
      })
    } else if (step.type === 'complete') {
      set({ login: idle, agentLogin: null })
      get().showToast(
        extra
          ? td(step.instructions || 'Your old messages come in now. That can take a while.')
          : `${name} is connected`,
        { tone: 'done' },
      )
      if (asked)
        void get()
          .answerAgent(asked, 'done', step.complete?.account_id)
          .catch(() => undefined)
      await get().loadAll()
    } else {
      // It needs something from the person after all.
      get().setView('add-account')
    }
  }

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
        const next = await getClient().submitLogin(step.login_id, {
          step_id: step.step_id,
          ...body,
        })
        if (!isCurrent(step)) return
        setStep(next)
      } catch (error) {
        if (!isCurrent(step)) return
        set((s) => ({ login: { ...s.login, busy: false, error: message(error) } }))
      }
      await settle()
    },

    async signInOnSite() {
      const step = get().login.step
      const spec = step?.cookies
      if (!step || !spec || !window.atrium) return
      set((s) => ({ login: { ...s.login, onSite: true, error: null } }))
      let error: string | null = null
      try {
        const result = await window.atrium.openLoginWindow({
          url: spec.url,
          userAgent: spec.user_agent,
          waitForUrlPattern: spec.wait_for_url_pattern,
          extractJs: spec.extract_js,
          fields: spec.fields,
        })
        if (!isCurrent(step)) return
        if (result.ok) {
          set((s) => ({ login: { ...s.login, onSite: false } }))
          return await get().submitLogin({ cookies: result.values })
        }
        if (!result.cancelled) error = result.error ?? 'The sign-in did not finish.'
      } catch (e) {
        if (!isCurrent(step)) return
        error = e instanceof Error ? e.message : 'The sign-in window could not open.'
      }
      set((s) => ({ login: { ...s.login, onSite: false, error } }))
      if (error || !get().login.away) return settle()
      // The person closed the window, and the page was closed already.
      const asked = get().agentLogin
      await get().cancelLogin()
      if (asked) get().endAgentLogin(asked)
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

    async leaveLogin() {
      const { step, busy, onSite } = get().login
      if (step && (busy || onSite)) set((s) => ({ login: { ...s.login, away: true } }))
      else await get().cancelLogin()
    },

    returnToLogin() {
      if (get().login.away) set((s) => ({ login: { ...s.login, away: false } }))
    },

    async finishLogin() {
      set({ login: idle, view: 'inbox' })
      await get().loadAll()
    },
  }
}
