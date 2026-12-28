import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '../../shared/ipc'
import type { Install } from './installType'
import type { PickedRelease } from './release'
import {
  AWAY_CHECK_MS,
  CHECK_EVERY_MS,
  FIRST_CHECK_MS,
  READY_CHECK_MS,
  RETRY_MS,
  UnclearAnswer,
  UpdateFlow,
  type FlowDeps,
} from './updateFlow'

const release = (version: string): PickedRelease => ({
  version,
  tag: `v${version}`,
  url: '',
  assets: new Map(),
})

function flow(over: Partial<FlowDeps> = {}) {
  const states: UpdateState[] = []
  const deps = {
    install: { kind: 'nsis', installOnQuit: true } as Install,
    timed: true,
    find: vi.fn(async (): Promise<PickedRelease | null> => release('2.0.0')),
    download: vi.fn(async (_r: PickedRelease, progress: (percent: number) => void) => {
      progress(40.2)
      progress(40.9)
      progress(100)
    }),
    apply: vi.fn(async () => undefined),
    mayRestart: () => false,
    cleanUp: vi.fn(async () => undefined),
    changed: (state: UpdateState) => states.push(state),
    ...over,
  }
  return { deps, states, subject: new UpdateFlow(deps) }
}
const statuses = (states: UpdateState[]): string[] => states.map((s) => s.status)

afterEach(() => vi.useRealTimers())

describe('UpdateFlow', () => {
  it('goes from checking to downloading to ready', async () => {
    const { subject, states } = flow()
    await subject.check()
    expect(statuses(states)).toEqual([
      'checking',
      'downloading',
      'downloading',
      'downloading',
      'ready',
    ])
    expect(states.map((s) => ('percent' in s ? s.percent : null))).toContain(40)
  })

  it('is up to date when there is nothing newer, and tidies up', async () => {
    const { subject, deps } = flow({ find: vi.fn(async () => null) })
    await subject.check()
    expect(subject.getState().status).toBe('current')
    expect(deps.cleanUp).toHaveBeenCalled()
  })

  it('reports a failed check and a failed download', async () => {
    const offline = flow({ find: vi.fn(async () => Promise.reject(new Error('offline'))) })
    await offline.subject.check()
    expect(offline.subject.getState().status).toBe('error')

    const damaged = flow({
      download: vi.fn(async () => Promise.reject(new Error('sha512 checksum mismatch'))),
    })
    await damaged.subject.check()
    expect(damaged.subject.getState()).toMatchObject({ status: 'error', version: '2.0.0' })
    await damaged.subject.install(true)
    expect(damaged.deps.apply).not.toHaveBeenCalled()
  })

  it('does not blame the internet connection when GitHub is busy', async () => {
    const { subject } = flow({ find: vi.fn(async () => Promise.reject(new UnclearAnswer('503'))) })
    await subject.check()
    expect(subject.getState()).toMatchObject({ message: expect.stringContaining('GitHub is busy') })
  })

  it('only names a version a copy cannot install', async () => {
    const { subject, deps } = flow({
      install: { kind: 'manual', reason: 'msi', file: 'Atrium-win-x64.msi' },
    })
    await subject.check()
    expect(subject.getState()).toMatchObject({ status: 'available', reason: 'msi' })
    expect(deps.download).not.toHaveBeenCalled()
    await subject.install(true)
    expect(deps.apply).not.toHaveBeenCalled()
  })

  it('keeps a downloaded update while looking for a newer one', async () => {
    const find = vi.fn(async (): Promise<PickedRelease | null> => release('2.0.0'))
    const { subject, deps } = flow({ find })
    await subject.check()
    find.mockRejectedValueOnce(new Error('offline'))
    await subject.check()
    expect(subject.getState()).toMatchObject({ status: 'ready', version: '2.0.0' })
    await subject.check()
    expect(deps.download).toHaveBeenCalledTimes(1)
    find.mockResolvedValueOnce(release('2.1.0'))
    await subject.check()
    expect(subject.getState()).toMatchObject({ status: 'ready', version: '2.1.0' })
  })

  it('drops a downloaded beta when betas are turned off, and looks again', async () => {
    const find = vi.fn(async (): Promise<PickedRelease | null> => release('2.0.0-beta.1'))
    const { subject, deps } = flow({ find })
    subject.setAuto(true)
    await subject.check()
    expect(subject.installsOnQuit()).toBe(true)
    find.mockResolvedValue(null)
    await subject.startOver()
    subject.setAuto(false)
    expect(subject.getState().status).toBe('current')
    expect(subject.found).toBeNull()
    await subject.install(true)
    expect(deps.apply).not.toHaveBeenCalled()
  })

  it('asks once when asked twice', async () => {
    const { subject, deps } = flow()
    await Promise.all([subject.check(), subject.check()])
    expect(deps.find).toHaveBeenCalledTimes(1)
  })

  it('checks a little after the start and then every few hours, only when on', async () => {
    vi.useFakeTimers()
    const { subject, deps } = flow({ find: vi.fn(async () => null) })
    subject.setAuto(true)
    expect(deps.find).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS)
    expect(deps.find).toHaveBeenCalledTimes(2)
    subject.setAuto(false)
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2)
    expect(deps.find).toHaveBeenCalledTimes(2)
  })

  it('fails in silence when nobody asked, and tries again soon', async () => {
    vi.useFakeTimers()
    const find = vi.fn(async (): Promise<PickedRelease | null> => release('2.0.0'))
    find.mockRejectedValueOnce(new Error('offline'))
    const { subject, states } = flow({ find })
    subject.setAuto(true)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    expect(subject.getState()).toEqual({ status: 'idle', auto: true })
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(subject.getState().status).toBe('ready')
    expect(statuses(states)).not.toContain('error')
    subject.setAuto(false)
  })

  it('answers a person who asks during an automatic check', async () => {
    vi.useFakeTimers()
    let fail = (_: Error): void => undefined
    const find = vi.fn(() => new Promise<null>((_, reject) => (fail = reject)))
    const { subject } = flow({ find })
    subject.setAuto(true)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    const asked = subject.check()
    fail(new Error('offline'))
    await asked
    expect(find).toHaveBeenCalledTimes(1)
    expect(subject.getState().status).toBe('error')
    subject.setAuto(false)
  })

  it('does not install while somebody is there; on quit only when on', async () => {
    const { subject, deps } = flow({ timed: false })
    await subject.check()
    expect(deps.apply).not.toHaveBeenCalled()
    expect(subject.installsOnQuit()).toBe(false)
    subject.setAuto(true)
    expect(subject.installsOnQuit()).toBe(true)
    await subject.install(false)
    expect(deps.apply).toHaveBeenCalledWith(expect.anything(), false, false)
    expect(subject.installsOnQuit()).toBe(false)
  })

  it('installs the newest release when a newer one came out after the download', async () => {
    const find = vi.fn(async (): Promise<PickedRelease | null> => release('2.0.0'))
    const { subject, deps } = flow({ find })
    await subject.check()
    find.mockResolvedValueOnce(release('2.2.0'))
    await subject.installNewest()
    expect(deps.download).toHaveBeenLastCalledWith(release('2.2.0'), expect.any(Function))
    expect(deps.apply).toHaveBeenCalledTimes(1)
    expect(deps.apply).toHaveBeenCalledWith(release('2.2.0'), true, false)
  })

  it('still installs the download when looking again fails', async () => {
    const find = vi.fn(async (): Promise<PickedRelease | null> => release('2.0.0'))
    const { subject, deps } = flow({ find })
    await subject.check()
    find.mockRejectedValueOnce(new Error('offline'))
    await subject.installNewest()
    expect(deps.download).toHaveBeenCalledTimes(1)
    expect(deps.apply).toHaveBeenCalledWith(release('2.0.0'), true, false)
  })

  it('looks more often while a download waits, so it stays the newest', async () => {
    vi.useFakeTimers()
    const { subject, deps } = flow()
    subject.setAuto(true)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    expect(subject.getState().status).toBe('ready')
    await vi.advanceTimersByTimeAsync(READY_CHECK_MS)
    expect(deps.find).toHaveBeenCalledTimes(2)
    subject.setAuto(false)
  })

  it('installs by itself once everybody is away, and then the newest', async () => {
    vi.useFakeTimers()
    const find = vi.fn(async (): Promise<PickedRelease | null> => release('2.0.0'))
    const mayRestart = vi.fn((_r: PickedRelease) => false)
    const { subject, deps } = flow({ find, mayRestart })
    subject.setAuto(true)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + AWAY_CHECK_MS * 3)
    expect(subject.getState().status).toBe('ready')
    expect(mayRestart).toHaveBeenCalledWith(release('2.0.0'))
    expect(deps.apply).not.toHaveBeenCalled()
    mayRestart.mockReturnValue(true)
    find.mockResolvedValue(release('2.1.0'))
    await vi.advanceTimersByTimeAsync(AWAY_CHECK_MS)
    expect(deps.apply).toHaveBeenCalledTimes(1)
    expect(deps.apply).toHaveBeenCalledWith(release('2.1.0'), true, true)
    subject.setAuto(false)
  })

  it('waits again for somebody who came back during the last look', async () => {
    vi.useFakeTimers()
    const mayRestart = vi.fn((_r: PickedRelease) => false)
    const { subject, deps } = flow({ mayRestart })
    subject.setAuto(true)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS)
    mayRestart.mockReturnValueOnce(true)
    await vi.advanceTimersByTimeAsync(AWAY_CHECK_MS)
    expect(deps.find).toHaveBeenCalledTimes(2)
    expect(deps.apply).not.toHaveBeenCalled()
    subject.setAuto(false)
  })

  it('does not install by itself when that is off or needs permission', async () => {
    vi.useFakeTimers()
    const off = flow({ mayRestart: vi.fn(() => true) })
    off.subject.setAuto(true)
    off.subject.setAuto(false)
    await off.subject.check()
    const asks = flow({
      install: { kind: 'nsis', installOnQuit: false },
      mayRestart: vi.fn(() => true),
    })
    asks.subject.setAuto(true)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + AWAY_CHECK_MS * 3)
    expect(asks.subject.getState().status).toBe('ready')
    expect(off.deps.apply).not.toHaveBeenCalled()
    expect(asks.deps.apply).not.toHaveBeenCalled()
    asks.subject.setAuto(false)
  })

  it('says so when installing fails', async () => {
    const { subject } = flow({ apply: vi.fn(async () => Promise.reject(new Error('no'))) })
    await subject.check()
    await expect(subject.install(true)).rejects.toThrow('Could not install')
    expect(subject.getState().status).toBe('error')
  })
})
