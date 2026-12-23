// node --test scripts/
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isClosed, nextBeta, promotable, versionBefore } from './next-version.mjs'
import { releaseNotes } from './release-notes.mjs'

test('the first release is 0.1.0', () => {
  assert.equal(nextBeta('minor', []), '0.1.0-beta.101')
  assert.equal(nextBeta('patch', ['v0.1.0-beta.3'], true), '0.1.0-beta.4')
})
test('a beta is followed by the next beta of the same version', () => {
  const tags = ['v0.1.0', 'v0.2.0-beta.1', 'v0.2.0-beta.10', 'v0.2.0-beta.9']
  assert.equal(nextBeta('minor', tags), '0.2.0-beta.11')
  assert.equal(nextBeta('patch', tags), '0.1.1-beta.101')
})
test('GitHub, which sorts tags as text, shows the newest beta of a version first', () => {
  const tags = []
  for (let i = 0; i < 150; i += 1) tags.push(`v${nextBeta('minor', tags)}`)
  assert.equal(tags[0], 'v0.1.0-beta.101')
  assert.deepEqual([...tags].sort(), tags)
})
test('an automatic beta never goes below a beta that is out', () => {
  assert.equal(nextBeta('patch', ['v0.1.0', 'v0.2.0-beta.1'], true), '0.2.0-beta.2')
  assert.equal(nextBeta('minor', ['v0.1.0', 'v0.1.1-beta.1'], true), '0.2.0-beta.101')
  // That beta became stable: start counting from there.
  assert.equal(nextBeta('patch', ['v0.2.0', 'v0.2.0-beta.7'], true), '0.2.1-beta.101')
})
test('versions are compared as numbers', () => {
  assert.equal(nextBeta('patch', ['v0.9.0', 'v0.10.0']), '0.10.1-beta.101')
  assert.equal(nextBeta('major', ['v0.9.0', 'v0.10.0']), '1.0.0-beta.101')
})
test('a pushed beta tag sets the version', () => {
  assert.equal(nextBeta('v2.0.0-beta.1', ['v1.0.0', 'v2.0.0-beta.1']), '2.0.0-beta.1')
  assert.throws(() => nextBeta('v1.0.0-beta.2', ['v1.0.0']), /already released/)
  assert.throws(() => nextBeta('v1.0.0; rm -rf /', []), /Not a version/)
})
test('only the last beta of a version that is not released yet can become stable', () => {
  const tags = ['v0.1.0', 'v0.2.0-beta.9', 'v0.2.0-beta.10', 'v0.1.0-beta.12', 'v0.3.0-beta.1']
  assert.deepEqual(promotable(tags), [
    { beta: '0.3.0-beta.1', stable: '0.3.0' },
    { beta: '0.2.0-beta.10', stable: '0.2.0' },
  ])
  assert.deepEqual(promotable([...tags, 'v0.2.0']), [{ beta: '0.3.0-beta.1', stable: '0.3.0' }])
  assert.deepEqual(promotable([...tags, 'v0.3.0']), [])
  assert.deepEqual(promotable(['banana', 'v1.0.0-rc.1']), [])
})
test('a version gets betas for a day, counted from its first', () => {
  const day = 24 * 3600
  const times = new Map([
    ['v0.1.0-beta.1', 0],
    ['v0.2.0-beta.1', 1000],
    ['v0.2.0-beta.2', 5000],
  ])
  const tags = [...times.keys()]
  assert.equal(isClosed(tags, times, 1000 + day - 1), false)
  assert.equal(isClosed(tags, times, 1000 + day), true)
  assert.equal(isClosed([...tags, 'v0.2.0'], times, 9 * day), false)
  assert.equal(isClosed([], times, day), false)
})
test('after a closed version the betas go on with a higher one', () => {
  const tags = ['v0.1.0-beta.1', 'v0.1.0-beta.17']
  assert.equal(versionBefore(tags), null)
  assert.equal(versionBefore(tags, true), 'v0.1.0-beta.17')
  assert.equal(nextBeta('minor', tags, true), '0.1.0-beta.18')
  assert.equal(nextBeta('minor', tags, true, true), '0.2.0-beta.101')
  assert.equal(nextBeta('patch', tags, true, true), '0.1.1-beta.101')
  // The closed version still waits for its stable release, or just got it.
  for (const next of [
    [...tags, 'v0.2.0-beta.1'],
    [...tags, 'v0.2.0-beta.1', 'v0.1.0'],
  ]) {
    assert.equal(nextBeta('patch', next, true), '0.2.0-beta.2')
    assert.equal(nextBeta('minor', next, true), '0.2.0-beta.2')
    assert.equal(nextBeta('minor', next), '0.2.0-beta.2')
  }
  assert.equal(versionBefore([...tags, 'v0.2.0-beta.1']), 'v0.1.0-beta.17')
  assert.equal(versionBefore([...tags, 'v0.2.0-beta.1', 'v0.1.0']), 'v0.1.0')
})
test('stable keeps coming out however many betas a day there are', () => {
  const minute = 60
  const day = 24 * 60 * minute
  for (const every of [20, 180]) {
    const times = new Map()
    const madeFrom = new Map()
    const stables = []
    // Two weeks from a Monday, with the times of the schedule in stable.yml.
    for (let now = 0; now < 14 * day; now += 5 * minute) {
      const today = Math.floor(now / day)
      const clock = (now % day) / minute
      if (today % 7 < 5 && [7, 10, 13].some((hour) => clock === hour * 60 + 25)) {
        const found = promotable([...times.keys()]).find(
          ({ beta }) => now - times.get(`v${beta}`) >= day,
        )
        if (found) {
          const code = madeFrom.get(`v${found.beta}`)
          // Nobody on a beta of this version has newer code than the stable release.
          for (const [tag, made] of madeFrom)
            if (tag.startsWith(`v${found.stable}-`)) assert.ok(made <= code, tag)
          times.set(`v${found.stable}`, now)
          stables.push(today)
        }
      }
      if ((now / minute) % every === 0) {
        const tags = [...times.keys()]
        const step = now % (every * minute * 5) ? 'patch' : 'minor'
        const tag = `v${nextBeta(step, tags, true, isClosed(tags, times, now))}`
        assert.ok(!times.has(tag), tag)
        times.set(tag, now)
        madeFrom.set(tag, now)
      }
    }
    // Every working day has one, once the first version is a day old.
    const working = Array.from({ length: 14 }, (_, d) => d).filter((d) => d % 7 < 5 && d > 2)
    for (const d of working) assert.ok(stables.includes(d), `every ${every} minutes, day ${d}`)
  }
})
test('the notes link every file and mark a beta', () => {
  const make = (tag) =>
    releaseNotes({ tag, repo: 'o/r', sizeOf: () => 134_400_000, changes: '## Changes' })
  const stable = make('v1.0.0')
  for (const f of [
    'mac-arm64.dmg',
    'mac-arm64.zip',
    'mac-x64.dmg',
    'win-x64.exe',
    'win-x64.msi',
    'win-x64-portable.exe',
    'linux-x64.AppImage',
    'linux-x64.deb',
  ])
    assert.ok(stable.includes(`releases/download/v1.0.0/Atrium-${f}"`), f)
  assert.ok(
    stable.includes('134 MB') &&
      stable.indexOf('## Changes') < stable.indexOf('## Installing') &&
      !stable.includes('This is a beta'),
  )
  assert.ok(make('v1.0.0-beta.1').startsWith('> **This is a beta**'))
})
