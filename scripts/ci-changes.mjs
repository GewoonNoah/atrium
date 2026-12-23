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
const GO_SETUP = /^\.github\/actions\//
/** What the sync server is built from (the test compares this with its imports), and the always-on image. */
const IMAGE =
  /^(Dockerfile|\.dockerignore)$|^deploy\/(always-on|cloud)\/Dockerfile|^core\/(cmd\/atriumd\/(alwayson|cloud)|Dockerfile$|\.dockerignore$|go\.(mod|sum)$|third_party\/|cmd\/atrium-sync\/|internal\/(infarisauth|syncserver|sync\/(proto|crypt))\/)/
/** Everything that decides whether an installer works and whether the app can update itself. */
const INSTALLERS =
  /^(\.github\/(workflows\/build\.yml$|actions\/)|core\/scripts\/|app\/(electron-builder\.yml$|build\/|scripts\/(before-pack\.cjs|update-test\.mjs)$|src\/main\/(update|util\/(update\w*|release|macSwap|installType))\.ts$))/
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
    workflows: some((f) => /^(\.github\/(workflows|actions)|scripts)\//.test(f)),
    core: some((f) => core(f) || GO_SETUP.test(f)),
    app: some(app),
    smoke: some(
      (f) =>
        GO_SETUP.test(f) ||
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
  for (const [job, run] of Object.entries(jobsFor(files, packers))) console.log(`${job}=${run}`)
}
