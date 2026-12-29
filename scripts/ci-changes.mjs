// Decides which CI jobs a change needs. Prints lines for $GITHUB_OUTPUT.
//   node scripts/ci-changes.mjs <base commit>   (no base: everything runs)
// When in doubt a job runs: a file is only left out where it cannot change the result.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const LOCK = 'app/package-lock.json'
const CI = /^(\.github\/workflows\/ci\.yml|scripts\/(ci-changes|together)\.mjs)$/
const DOCS = /\.md$/
const TESTS = /(_test\.go|\.test\.(ts|tsx|mts|mjs))$/
/** Tools that people run by hand; CI only lints them. */
const TOOLS = /^app\/scripts\/(perf|screenshots|make-[\w-]+)\.(mjs|cjs)$/
/** What the tests and the format check of the app read outside app/ (the test looks for more). */
const APP_READS =
  /^(\.editorconfig|core\/internal\/(handsfree\/control\.go|sync\/(settings_policy\.go|crypt\/testdata\/web\.json)))$/
/** What the tests of the core read outside core/. */
const CORE_READS = /^docs\/(hands-free|api|api-mail)\.md$/
/** What licenses.test.mjs reads, besides the workflows and the config of the installers. */
const LICENCES = /^(THIRD-PARTY-LICENSES\.txt|app\/package-lock\.json|core\/go\.mod)$/
const APP_SETUP = /^\.github\/actions\/app\//
const GO_SETUP = /^\.github\/actions\/(?!app\/)/
/**
 * What the sync server is built from, and the always-on image. The test compares this with the
 * imports of the server, so it also runs when that code changes.
 */
const IMAGE =
  /^(Dockerfile|\.dockerignore|scripts\/(changelog|next-version|server-id)\.mjs)$|^deploy\/(always-on|cloud)\/Dockerfile|^core\/(cmd\/atriumd\/(alwayson|cloud)|Dockerfile$|\.dockerignore$|go\.(mod|sum)$|third_party\/|cmd\/atrium-sync\/|internal\/(atrest|confine|egress|fitframe|infarisauth|syncserver|sync\/(proto|crypt))\/)/
/** Everything that decides whether an installer works and whether the app can update itself. */
const INSTALLERS =
  /^(\.github\/(workflows\/(build|installer)\.yml$|actions\/)|scripts\/(sign-release\.mjs|background\.sh|together\.mjs)$|core\/scripts\/|app\/(electron-builder\.yml$|build\/|scripts\/(before-pack\.cjs|build-desktop\.sh|mac-share\.cjs|try-mac\.sh|try-win\.ps1|msi\.cjs|(smoke|drive|update-test)\.mjs)$|src\/renderer\/src\/features\/UpdateNotice\.tsx$|src\/main\/(update|util\/(update\w*|release|semver|macSwap|installType|installing))\.ts$))/
const PACKERS =
  /(^|\/)(electron[\w-]*|@electron\/[\w-]+|app-builder[\w-]*|builder-util[\w-]*|dmg-[\w-]+)$/

/** Whether Electron, the installer builder or the updater has another version. */
export function packersChanged(before, after) {
  const versions = (lock) =>
    JSON.stringify(
      Object.entries(lock.packages ?? {})
        .filter(([name]) => PACKERS.test(name))
        .map(([name, { version }]) => `${name}@${version}`)
        .sort(),
    )
  return versions(before) !== versions(after)
}

/**
 * A normal pull request splits the longest suites, including their serial tests.
 * When building installers, leave runners free for packaging. There is time
 * to run the full suite on each system in parallel with the builds.
 */
export function coreTests(installers) {
  const include = []
  for (const os of ['ubuntu-latest', 'windows-latest', 'macos-latest']) {
    if (installers) {
      include.push({ os, group: 'all', filter: '' })
      continue
    }
    const ranges = os === 'macos-latest' ? ['A-M'] : ['A-H', 'I-S']
    for (const group of ranges) include.push({ os, group, filter: `-run=^Test[${group}]` })
    // The complement includes examples, fuzz seeds and new names outside the ranges.
    include.push({ os, group: 'rest', filter: `-skip=^Test[${ranges.join('')}]` })
    include.push({ os, group: 'packages', filter: '' })
  }
  return { include }
}

/** files: the changed paths, or null when unknown. packers: see packersChanged. */
export function jobsFor(files, packers = false) {
  // The installers of main are built and tried by the Beta workflow.
  const installers = packers || !!files?.some((f) => INSTALLERS.test(f))
  if (!files || files.some((f) => CI.test(f))) {
    return { workflows: true, core: true, app: true, smoke: true, image: true, installers }
  }
  const some = (test) => files.some(test)
  const core = (f) => f.startsWith('core/') && !DOCS.test(f)
  const app = (f) => f.startsWith('app/')
  return {
    workflows: some(
      (f) =>
        /^(\.github\/(workflows|actions)|scripts)\//.test(f) ||
        LICENCES.test(f) ||
        (IMAGE.test(f) && f.endsWith('.go') && !TESTS.test(f)),
    ),
    core: some((f) => core(f) || CORE_READS.test(f) || GO_SETUP.test(f)),
    app: some((f) => app(f) || APP_READS.test(f) || APP_SETUP.test(f)),
    smoke: some(
      (f) =>
        GO_SETUP.test(f) ||
        APP_SETUP.test(f) ||
        ((core(f) || app(f)) && !DOCS.test(f) && !TESTS.test(f) && !TOOLS.test(f)),
    ),
    image: some((f) => GO_SETUP.test(f) || (IMAGE.test(f) && !DOCS.test(f) && !TESTS.test(f))),
    installers,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2]
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 })
  let files = null
  let packers = false
  if (base) {
    // Without renames a moved file counts at its old and its new place.
    files = git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD')
      .split('\0')
      .filter(Boolean)
    if (files.includes(LOCK)) {
      const lock = (commit) => JSON.parse(git('show', `${commit}:${LOCK}`))
      packers = packersChanged(lock(base), lock('HEAD'))
    }
  }
  console.error(files ? files.join('\n') : 'No commit to compare with: everything runs.')
  const jobs = jobsFor(files, packers)
  for (const [job, run] of Object.entries(jobs)) console.log(`${job}=${run}`)
  const tests = coreTests(process.env.EVENT === 'pull_request' && jobs.installers)
  console.log(`tests=${JSON.stringify(tests)}`)
}
