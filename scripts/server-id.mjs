// Prints which code the sync server is made of: a hash of its sources, without the tests.
//   node scripts/server-id.mjs [folder of the repository]
// The Dockerfile puts it in the server and scripts/page.mjs puts it in a page, so a server only takes
// a page that was made with its own code (core/internal/syncserver/page.go).
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** ci-changes.test.mjs compares this with the imports of the server. */
export const SERVER = [
  'core/go.mod',
  'core/go.sum',
  'core/cmd/atrium-sync/',
  'core/internal/atrest/',
  'core/internal/fitframe/',
  'core/internal/infarisauth/',
  'core/internal/sync/crypt/',
  'core/internal/sync/proto/',
  'core/internal/syncserver/',
  'core/third_party/',
]
/** Not in the server, or not in the build of the image (.dockerignore). */
const LEFT_OUT = /_test\.go$|\/testdata\/|\.(exe|test|db|db-wal|db-shm)$|\/\.(env[^/]*|DS_Store)$/

export const inServer = (file) =>
  !LEFT_OUT.test(file) && SERVER.some((part) => (part.endsWith('/') ? file.startsWith(part) : file === part))

export function serverId(root) {
  const files = SERVER.flatMap((part) =>
    part.endsWith('/')
      ? readdirSync(join(root, part), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name).slice(join(root, '/').length))
          .map((file) => file.replaceAll('\\', '/'))
      : [part],
  )
  const hash = createHash('sha256')
  for (const file of files.filter(inServer).sort()) {
    const body = readFileSync(join(root, file))
    hash.update(`${file}\n${body.length}\n`).update(body)
  }
  return hash.digest('hex').slice(0, 32)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(serverId(process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url))))
}
