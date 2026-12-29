/** Where Claude Code is, how it is started and what it says. Pure, no electron imports. */
import { posix, win32 } from 'node:path'

type Env = Record<string, string | undefined>

/**
 * Where the program can be, best first. An app that is not started from a terminal often misses the
 * folders of the person in its PATH, so the usual ones are in the list too. On Windows npm only puts
 * a script in the PATH; that needs a shell to start, so this finds the program behind it.
 */
export function claudePlaces(platform: string, env: Env, home: string): string[] {
  const windows = platform === 'win32'
  const { join, isAbsolute } = windows ? win32 : posix
  const path = (windows ? (env.Path ?? env.PATH) : env.PATH) ?? ''
  const inPath = path
    .split(windows ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    // A folder such as "." would be whatever folder Atrium was started in.
    .filter((dir) => isAbsolute(dir))
  const usual = windows
    ? [join(home, '.local', 'bin'), ...(env.APPDATA ? [join(env.APPDATA, 'npm')] : [])]
    : [
        join(home, '.local', 'bin'),
        join(home, '.claude', 'local'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(home, '.npm-global', 'bin'),
        join(home, '.volta', 'bin'),
        join(home, '.bun', 'bin'),
      ]
  const npm = ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe']
  const places = [...inPath, ...usual].flatMap((dir) =>
    windows ? [join(dir, 'claude.exe'), join(dir, ...npm)] : [join(dir, 'claude')],
  )
  return [...new Set(places)]
}

/** The folder in the home folder where Claude Code keeps a sign-in when nothing else is set. */
const STANDARD_FOLDER = '.claude'

/**
 * Whether this can be a folder with a sign-in. People with more than one, such as for home and work,
 * keep them beside each other and choose with CLAUDE_CONFIG_DIR, often in a shell that Atrium was
 * not started from. It is only ever the name of a folder in the home folder, never a path.
 */
export const isClaudeFolder = (name: unknown): name is string =>
  typeof name === 'string' && /^\.claude([-_.][\w.-]{1,60})?$/.test(name)

/** The folder that Claude Code uses without a choice; empty when it is not one of those above. */
export function usedClaudeFolder(platform: string, env: Env, home: string): string {
  const { dirname, basename, resolve } = platform === 'win32' ? win32 : posix
  if (!env.CLAUDE_CONFIG_DIR) return STANDARD_FOLDER
  const path = resolve(env.CLAUDE_CONFIG_DIR)
  const name = basename(path)
  return dirname(path) === resolve(home) && isClaudeFolder(name) ? name : ''
}

/** The variables for a program that has to use the sign-in in that folder; empty changes nothing. */
export function claudeEnv(platform: string, env: Env, home: string, folder: string): Env {
  if (!folder || folder === usedClaudeFolder(platform, env, home)) return env
  const { CLAUDE_CONFIG_DIR: _, ...rest } = env
  // The standard folder has to stay unnamed: with a name Claude Code looks for another sign-in.
  if (folder === STANDARD_FOLDER) return rest
  return { ...rest, CLAUDE_CONFIG_DIR: (platform === 'win32' ? win32 : posix).join(home, folder) }
}

export const CLAUDE_MODELS = ['haiku', 'sonnet', 'opus'] as const
export type ClaudeModel = (typeof CLAUDE_MODELS)[number]

export const isClaudeModel = (value: unknown): value is ClaudeModel =>
  (CLAUDE_MODELS as readonly unknown[]).includes(value)

/**
 * One question and one answer: no tools, no settings, hooks, servers or notes of the person, and
 * nothing kept. What people wrote goes in over stdin, so it is not in the list of processes.
 */
export const claudeArgs = (model: ClaudeModel, instruction: string): string[] => [
  '--print',
  '--model',
  model,
  '--effort',
  'low',
  '--tools',
  '',
  '--safe-mode',
  '--restricted',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--no-session-persistence',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--system-prompt',
  instruction,
]

export const claudeQuestion = (text: string): string =>
  `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`

/** The last result in what Claude Code printed, one JSON object per line. */
export function readClaude(output: string): { text: string; failed: boolean } | null {
  let found: { text: string; failed: boolean } | null = null
  for (const line of output.split('\n')) {
    if (!line.includes('"result"')) continue
    try {
      const said = JSON.parse(line) as { type?: unknown; result?: unknown; is_error?: unknown }
      if (said.type !== 'result') continue
      found = {
        text: typeof said.result === 'string' ? said.result.trim() : '',
        failed: said.is_error !== false,
      }
    } catch {
      // Not a line of its own protocol.
    }
  }
  return found
}

/** What `claude auth status` says. The address and organisation in it are not used. */
export function readClaudeStatus(output: string): { signedIn: boolean; plan: string } {
  try {
    const said = JSON.parse(output) as { loggedIn?: unknown; subscriptionType?: unknown }
    const plan = typeof said.subscriptionType === 'string' ? said.subscriptionType : ''
    return { signedIn: said.loggedIn === true, plan: /^[a-z_]{1,20}$/i.test(plan) ? plan : '' }
  } catch {
    return { signedIn: false, plan: '' }
  }
}

/** A readable reason for a question that failed. */
export function claudeProblem(said: string): string {
  if (/unknown option/i.test(said))
    return 'This version of Claude Code is too old for Atrium. Update it and try again.'
  if (/log ?in|logged out|authenticat|oauth|api key|401/i.test(said))
    return 'Claude Code is not signed in. Run “claude auth login” in a terminal and try again.'
  if (/limit|429|quota|credit/i.test(said))
    return 'You reached a limit of your Claude plan. Try again later.'
  return 'Claude Code could not answer. Try again in a moment.'
}
