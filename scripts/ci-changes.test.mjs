// node --test scripts/
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { jobsFor, packersChanged } from './ci-changes.mjs'

const jobs = (...files) =>
  Object.entries(jobsFor(files))
    .filter(([, run]) => run)
    .map(([job]) => job)
    .join(' ')

test('a change runs only the jobs that can notice it', () => {
  assert.equal(jobs('README.md', 'docs/api.md', 'docs/images/logo.svg'), '')
  assert.equal(jobs('core/internal/api/server.go'), 'core smoke')
  assert.equal(jobs('core/internal/api/server_test.go'), 'core')
  assert.equal(jobs('core/internal/syncserver/server.go'), 'core smoke image')
  assert.equal(jobs('Dockerfile'), 'image')
  assert.equal(jobs('.dockerignore'), 'image')
  assert.equal(jobs('deploy/always-on/Dockerfile'), 'image')
  assert.equal(jobs('deploy/cloud/Dockerfile'), 'image')
  assert.equal(jobs('core/cmd/atriumd/alwayson.go'), 'core smoke image')
  assert.equal(jobs('app/src/renderer/src/App.tsx'), 'app smoke')
  assert.equal(jobs('app/src/renderer/src/lib/chats.test.ts', 'app/README.md'), 'app')
  assert.equal(jobs('app/scripts/perf.mjs'), 'app')
  assert.equal(jobs('scripts/next-version.mjs'), 'workflows')
  assert.equal(jobs('.github/workflows/beta.yml'), 'workflows')
})
test('the installers are tried when they or the updater change', () => {
  assert.equal(jobs('app/electron-builder.yml'), 'app smoke installers')
  assert.equal(jobs('app/src/main/util/updateFlow.ts'), 'app smoke installers')
  assert.equal(jobs('app/src/main/util/updateFlow.test.ts'), 'app')
  assert.equal(jobs('.github/workflows/build.yml'), 'workflows installers')
  assert.equal(jobs('.github/actions/go/action.yml'), 'workflows core smoke image installers')
  assert.equal(jobs('core/scripts/build-signal.sh'), 'core smoke installers')
})
test('everything runs when CI itself changes or the changes are unknown', () => {
  const all = 'workflows core app smoke image'
  assert.equal(jobs('.github/workflows/ci.yml', 'README.md'), all)
  assert.equal(jobs('scripts/ci-changes.mjs'), all)
  assert.equal(jobs('scripts/together.mjs'), all)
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
test('the image is built for every package that the sync server uses', () => {
  const core = new URL('../core/', import.meta.url)
  const seen = new Set()
  const visit = (folder) => {
    if (seen.has(folder)) return
    seen.add(folder)
    for (const name of readdirSync(new URL(`${folder}/`, core))) {
      if (!name.endsWith('.go') || name.endsWith('_test.go')) continue
      assert.equal(jobsFor([`core/${folder}/${name}`]).image, true, `core/${folder}/${name}`)
      const source = readFileSync(new URL(`${folder}/${name}`, core), 'utf8')
      for (const [, next] of source.matchAll(/"github\.com\/IAMichan\/atrium\/core\/([\w/-]+)"/g))
        visit(next)
    }
  }
  visit('cmd/atrium-sync')
  assert.ok(seen.size > 1)
})
