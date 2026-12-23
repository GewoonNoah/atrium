// Runs commands side by side and shows the output of each in one piece, so that a CI job does not
// wait for one before it starts the next.
//   node scripts/together.mjs "lint=npm run lint" "test=npm test"
// Every command runs to its end, also when another one fails: you see all problems at once.
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

/** "name=command" in two parts. The command can have more of the = signs. */
export function parse(arg) {
  const at = arg.indexOf('=')
  if (at < 1 || !arg.slice(at + 1).trim()) throw new Error(`Not name=command: ${arg}`)
  return { name: arg.slice(0, at), command: arg.slice(at + 1) }
}

/** Runs one command in bash, and gives its exit code, output and time. */
function run({ name, command }) {
  return new Promise((done) => {
    const start = Date.now()
    const out = []
    const child = spawn('bash', ['-eo', 'pipefail', '-c', command], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const end = (code) =>
      done({
        name,
        code,
        output: Buffer.concat(out).toString(),
        seconds: (Date.now() - start) / 1000,
      })
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => out.push(d))
    child.on('error', (err) => {
      out.push(Buffer.from(String(err)))
      end(1)
    })
    // Without a code a signal ended it, such as when the runner has no memory left.
    child.on('close', (code) => end(code ?? 1))
  })
}

/** Runs all commands, prints each when it is done, and gives the names of those that failed. */
export async function together(args, print = console.log) {
  const failed = []
  await Promise.all(
    args.map(parse).map(async (job) => {
      const { name, code, output, seconds } = await run(job)
      const result = `${name}: ${code === 0 ? 'ok' : `failed with code ${code}`} in ${seconds.toFixed(1)} s`
      // A failure is not folded, so that it is the first thing you see.
      print(
        code === 0
          ? `::group::${result}\n${output}\n::endgroup::`
          : `${output}\n::error::${result}`,
      )
      if (code !== 0) failed.push(name)
    }),
  )
  return failed
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const failed = await together(process.argv.slice(2))
  if (failed.length > 0) process.exitCode = 1
}
