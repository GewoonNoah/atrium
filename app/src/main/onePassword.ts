import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { isRef, parseLogins, parseSecrets, type Login, type Secrets } from './util/passwordFill'

/**
 * The command line program of 1Password (`op`), which asks the 1Password app for permission each
 * time. Atrium keeps no password: it asks for one login when you press the button, types it, and
 * lets go of it.
 */

const SET_UP =
  'Turn on “Integrate with the 1Password CLI” in 1Password, Settings, Developer, and try again.'
const MISSING =
  'The command line tool of 1Password (op) is not installed. Install it from 1password.com/downloads/command-line, then turn on “Integrate with the 1Password CLI” in 1Password, Settings, Developer.'
const CLOSED = 'Open the 1Password app and unlock it, then try again.'
const WAITED = 'Allow Atrium in the 1Password app, then try again.'

const NAMES = process.platform === 'win32' ? ['op.exe'] : ['op']

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** On the PATH, or where the installers of 1Password put it. */
export async function findOp(): Promise<string | null> {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const local = process.env.LOCALAPPDATA
  if (local) dirs.push(join(local, 'Microsoft', 'WinGet', 'Links'))
  dirs.push('C:\\Program Files\\1Password CLI', '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin')
  for (const dir of dirs) {
    for (const name of NAMES) if (await exists(join(dir, name))) return join(dir, name)
  }
  // winget keeps it in a folder of its own.
  if (local) {
    const { readdir } = await import('node:fs/promises')
    const root = join(local, 'Microsoft', 'WinGet', 'Packages')
    for (const folder of await readdir(root).catch(() => [] as string[])) {
      if (
        folder.startsWith('AgileBits.1Password.CLI') &&
        (await exists(join(root, folder, 'op.exe')))
      )
        return join(root, folder, 'op.exe')
    }
  }
  return null
}

/** What `op` said, as a sentence for a person. Never contains what was asked for. */
export function friendly(stderr: string, killed: boolean): string {
  const said = stderr.toLowerCase()
  if (killed || /timed out|timeout|dismissed|denied|cancel/.test(said)) return WAITED
  if (/connecting to desktop app|cannot connect to|locked/.test(said)) return CLOSED
  if (/not signed in|no accounts|sign in|integrat|authoriz|desktop app/.test(said)) return SET_UP
  const line = stderr
    .split('\n')
    .map((l) => l.replace(/^\[[A-Z]+\]\s*\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s*/, '').trim())
    .find(Boolean)
  return line ? line.slice(0, 200) : 'The 1Password tool did not answer.'
}

export type Runner = (args: string[]) => Promise<string>

async function runOp(args: string[]): Promise<string> {
  const op = await findOp()
  if (!op) throw new Error(MISSING)
  return new Promise((resolve, reject) => {
    // An argument list, never a command line: nothing in it is read by a shell.
    execFile(
      op,
      args,
      { timeout: 90_000, windowsHide: true, maxBuffer: 32 << 20, env: process.env },
      (error, stdout, stderr) => {
        if (error) reject(new Error(friendly(stderr, 'killed' in error && error.killed === true)))
        else resolve(stdout)
      },
    )
  })
}

export class OnePassword {
  constructor(private readonly run: Runner = runOp) {}

  /** The account that had the login last time. It is asked first. */
  private last = ''

  /**
   * The logins, one account after another: the 1Password app asks for permission for each, so it
   * stops as soon as `enough` says so. An account that does not answer does not stop the others.
   */
  async logins(enough: (logins: Login[]) => boolean = () => false): Promise<Login[]> {
    const accounts = JSON.parse(await this.run(['account', 'list', '--format', 'json'])) as {
      account_uuid?: string
    }[]
    const uuids = accounts.map((a) => a.account_uuid).filter((id): id is string => !!id)
    if (uuids.length === 0) throw new Error(SET_UP)
    uuids.sort((a, b) => Number(b === this.last) - Number(a === this.last))
    const found: Login[] = []
    let worked = false
    let problem: unknown
    for (const uuid of uuids) {
      const args = ['item', 'list', '--account', uuid, '--categories', 'Login', '--format', 'json']
      try {
        found.push(...parseLogins(uuid, JSON.parse(await this.run(args))))
        worked = true
      } catch (error) {
        problem ??= error
        continue
      }
      if (enough(found)) break
    }
    if (!worked) throw problem
    return found
  }

  /** One login with its password. Hold it as short as possible. */
  async secrets(ref: string): Promise<Secrets> {
    if (!isRef(ref)) throw new Error('That is not a login of 1Password.')
    const [account, item] = ref.split(':') as [string, string]
    this.last = account
    const got = parseSecrets(
      JSON.parse(
        await this.run(['item', 'get', item, '--account', account, '--format', 'json', '--reveal']),
      ),
    )
    if (!got) throw new Error('This login in 1Password has no password.')
    return got
  }
}
