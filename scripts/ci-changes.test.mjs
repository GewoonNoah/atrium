// node --test scripts/
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { coreTests, jobsFor, packersChanged } from './ci-changes.mjs'
import { inServer, SERVER } from './server-id.mjs'

const jobs = (...files) =>
  Object.entries(jobsFor(files))
    .filter(([, run]) => run)
    .map(([job]) => job)
    .join(' ')

test('each native test runs once per system, including examples and fuzz seeds', () => {
  const letters = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (c) => `Test${c}ase`)
  const names = [...letters, 'Test', 'Test_One', 'Test2', 'TestÉ', 'Example', 'FuzzDecode']
  for (const os of ['ubuntu-latest', 'windows-latest', 'macos-latest']) {
    const groups = coreTests(false).include.filter((job) => job.os === os)
    assert.equal(groups.filter((job) => job.group === 'packages').length, 1)
    for (const name of names) {
      const runs = groups.filter(({ filter }) => {
        if (!filter) return false
        const [flag, pattern] = filter.split('=')
        return new RegExp(pattern).test(name) === (flag === '-run')
      })
      assert.equal(runs.length, 1, `${os} ${name}`)
    }
    const full = coreTests(true).include.filter((job) => job.os === os)
    assert.deepEqual(full, [{ os, group: 'all', filter: '' }])
  }
})

test('a change runs only the jobs that can notice it', () => {
  assert.equal(jobs('README.md', 'docs/web.md', 'docs/images/logo.svg'), '')
  assert.equal(jobs('docs/api.md'), 'core')
  assert.equal(jobs('core/internal/api/server.go'), 'core smoke')
  assert.equal(jobs('core/internal/api/server_test.go'), 'core')
  assert.equal(jobs('core/internal/syncserver/server.go'), 'workflows core smoke image')
  assert.equal(jobs('core/internal/syncserver/server_test.go'), 'core')
  assert.equal(jobs('Dockerfile'), 'image')
  assert.equal(jobs('.dockerignore'), 'image')
  assert.equal(jobs('scripts/changelog.mjs'), 'workflows image')
  assert.equal(jobs('deploy/always-on/Dockerfile'), 'image')
  assert.equal(jobs('deploy/cloud/Dockerfile'), 'image')
  assert.equal(jobs('core/cmd/atriumd/alwayson.go'), 'workflows core smoke image')
  assert.equal(jobs('app/src/renderer/src/App.tsx'), 'app smoke')
  assert.equal(jobs('app/src/renderer/src/lib/chats.test.ts', 'app/README.md'), 'app')
  assert.equal(jobs('app/scripts/perf.mjs'), 'app')
  assert.equal(jobs('scripts/next-version.mjs'), 'workflows image')
  assert.equal(jobs('app/package-lock.json'), 'workflows app smoke')
  assert.equal(jobs('THIRD-PARTY-LICENSES.txt'), 'workflows')
  assert.equal(jobs('.github/workflows/beta.yml'), 'workflows')
})
test('the installers are tried when they or the updater change', () => {
  assert.equal(jobs('app/electron-builder.yml'), 'app smoke installers')
  assert.equal(jobs('app/src/main/util/updateFlow.ts'), 'app smoke installers')
  assert.equal(jobs('app/src/main/util/updateFlow.test.ts'), 'app')
  // The update test reads this card and clicks on it.
  assert.equal(jobs('app/src/renderer/src/features/UpdateNotice.tsx'), 'app smoke installers')
  assert.equal(jobs('app/src/main/util/installing.ts'), 'app smoke installers')
  // The update test signs its release with it.
  assert.equal(jobs('scripts/sign-release.mjs'), 'workflows installers')
  assert.equal(jobs('.github/workflows/build.yml'), 'workflows installers')
  assert.equal(jobs('.github/workflows/installer.yml'), 'workflows installers')
  assert.equal(jobs('core/scripts/build-core.sh'), 'core smoke installers')
  assert.equal(jobs('app/scripts/build-desktop.sh'), 'app smoke installers')
  assert.equal(jobs('app/scripts/try-win.ps1'), 'app smoke installers')
  assert.equal(jobs('app/scripts/try-mac.sh'), 'app smoke installers')
  assert.equal(jobs('scripts/background.sh'), 'workflows installers')
  assert.equal(jobs('app/scripts/msi.cjs'), 'app smoke installers')
  // Only the installers run these on macOS.
  assert.equal(jobs('app/scripts/smoke.mjs'), 'app smoke installers')
  assert.equal(jobs('app/scripts/drive.mjs'), 'app smoke installers')
  assert.equal(jobs('.github/actions/app/action.yml'), 'workflows app smoke installers')
  assert.equal(jobs('.github/actions/go/action.yml'), 'workflows core smoke image installers')
  assert.equal(jobs('core/scripts/build-signal.sh'), 'core smoke installers')
})
test('everything runs when CI itself changes or the changes are unknown', () => {
  const all = 'workflows core app smoke image'
  assert.equal(jobs('.github/workflows/ci.yml', 'README.md'), all)
  assert.equal(jobs('scripts/ci-changes.mjs'), all)
  assert.equal(jobs('scripts/together.mjs'), all + ' installers')
  assert.deepEqual(jobsFor(null), jobsFor(['.github/workflows/ci.yml']))
})
test('a change to CI does not hide a change to the installers', () => {
  assert.equal(jobsFor(['.github/workflows/ci.yml', 'app/build/installer.nsh']).installers, true)
})
test('only a new Electron, builder or updater counts in the lock file', () => {
  const lock = (electron, react) => ({
    packages: {
      'node_modules/electron': { version: electron },
      'node_modules/react': { version: react },
    },
  })
  assert.equal(packersChanged(lock('1.0.0', '1.0.0'), lock('1.0.0', '2.0.0')), false)
  assert.equal(packersChanged(lock('1.0.0', '1.0.0'), lock('1.0.1', '1.0.0')), true)
})
test('tests run when a file of another folder that they read changes', () => {
  const root = new URL('../', import.meta.url)
  const reads = (folder, tests, outside) =>
    readdirSync(new URL(folder, root), { recursive: true })
      .filter((name) => tests.test(name))
      .flatMap((name) => [
        ...readFileSync(new URL(folder + name.replaceAll('\\', '/'), root), 'utf8').matchAll(outside),
      ])
      .map(([, file]) => file)
  const app = reads('app/src/', /\.test\.tsx?$/, /\.\.\/((?:core|docs)\/[\w./-]+\.\w+)'/g)
  const core = reads('core/internal/', /_test\.go$/, /"(?:\.\.\/)+((?:app|docs)\/[\w./-]+\.\w+)"/g)
  assert.ok(app.length > 0 && core.length > 0)
  for (const file of app) assert.equal(jobsFor([file]).app, true, file)
  for (const file of core) assert.equal(jobsFor([file]).core, true, file)
})
test('the image is built, and the server gets another number, for every package that the sync server uses', () => {
  const core = new URL('../core/', import.meta.url)
  const seen = new Set()
  const visit = (folder) => {
    if (seen.has(folder)) return
    seen.add(folder)
    for (const name of readdirSync(new URL(`${folder}/`, core))) {
      if (!name.endsWith('.go') || name.endsWith('_test.go')) continue
      assert.equal(jobsFor([`core/${folder}/${name}`]).image, true, `core/${folder}/${name}`)
      assert.ok(inServer(`core/${folder}/${name}`), `core/${folder}/${name}`)
      const source = readFileSync(new URL(`${folder}/${name}`, core), 'utf8')
      for (const [, next] of source.matchAll(/"github\.com\/IAMichan\/atrium\/core\/([\w/-]+)"/g))
        visit(next)
    }
  }
  visit('cmd/atrium-sync')
  assert.ok(seen.size > 1)
  // Nothing more either: every other change can go live without a restart of the server.
  const folders = SERVER.filter((part) => /^core\/(cmd|internal)\//.test(part))
  assert.deepEqual(folders, [...seen].map((folder) => `core/${folder}/`).sort())
})
