import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { access, constants, mkdir, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import type { AiClaudeParams, ClaudeState } from '../shared/ipc'
import { proxyForPrograms } from './proxy'
import {
  claudeArgs,
  claudeEnv,
  claudePlaces,
  claudeProblem,
  claudeQuestion,
  isClaudeFolder,
  isClaudeModel,
  readClaude,
  readClaudeStatus,
  usedClaudeFolder,
} from './util/claudeCode'

/**
 * AI help from the Claude Code that a person installed and signed in to themselves. Atrium starts
 * that program and reads its answer. It never signs in for them and never sees the sign-in.
 */

const ANSWER_MS = 90_000
const STATUS_MS = 15_000
const KEEP_READY_MS = 5 * 60_000
const KEEP_MISSING_MS = 5000
/** How long a started program waits for the next suggestion. It takes a second to start. */
const SPARE_MS = 60_000
const MAX_CHARS = 400_000
const MAX_OUTPUT = 4 * 1024 * 1024

async function find(): Promise<string | null> {
  for (const place of claudePlaces(process.platform, process.env, homedir())) {
    try {
      await access(place, constants.X_OK)
      return place
    } catch {
      // Not here.
    }
  }
  return null
}

/** An empty folder, so that no project of the person comes along. */
async function folder(): Promise<string> {
  const path = join(app.getPath('userData'), 'claude-code')
  await mkdir(path, { recursive: true })
  return path
}

/** The names of the folders with a sign-in. Nothing in them is read. */
async function signIns(): Promise<string[]> {
  const home = homedir()
  const names = (await readdir(home).catch(() => [])).filter(isClaudeFolder)
  const found = await Promise.all(
    names.map((name) =>
      // Other programs have folders with such a name too.
      access(name === '.claude' ? join(home, name) : join(home, name, '.claude.json')).then(
        () => [name],
        () => [],
      ),
    ),
  )
  return found.flat().sort()
}

const running = new Set<ChildProcessWithoutNullStreams>()

function start(
  program: string,
  args: string[],
  cwd: string,
  signIn: string,
): ChildProcessWithoutNullStreams {
  const proxy = proxyForPrograms()
  const own = claudeEnv(process.platform, process.env, homedir(), signIn)
  const env = proxy ? { ...own, HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy } : own
  const child = spawn(program, args, { cwd, env, windowsHide: true })
  running.add(child)
  child.once('close', () => running.delete(child))
  child.once('error', () => running.delete(child))
  // Text for a program that just stopped; its end tells what was wrong.
  child.stdin.on('error', () => undefined)
  return child
}

interface Ended {
  out: string
  err: string
}

/** Everything a program prints until it stops. */
function collect(child: ChildProcessWithoutNullStreams): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    const keep = (list: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OUTPUT) child.kill()
      else list.push(chunk)
    }
    child.stdout.on('data', keep(out))
    child.stderr.on('data', keep(err))
    child.once('error', reject)
    child.once('close', () =>
      resolve({
        out: Buffer.concat(out).toString('utf8'),
        err: Buffer.concat(err).toString('utf8'),
      }),
    )
  })
}

async function within(
  child: ChildProcessWithoutNullStreams,
  ended: Promise<Ended>,
  ms: number,
): Promise<Ended> {
  let late = false
  const timer = setTimeout(() => {
    late = true
    child.kill()
  }, ms)
  try {
    const result = await ended
    if (late) throw new Error('The AI service took too long to answer. Try again.')
    return result
  } finally {
    clearTimeout(timer)
  }
}

let known: { at: number; ready: boolean; signIn: string; state: Promise<ClaudeState> } | null = null

async function look(signIn: string): Promise<ClaudeState> {
  const [program, folders] = await Promise.all([find(), signIns()])
  const used = signIn || usedClaudeFolder(process.platform, process.env, homedir())
  const state = { installed: program !== null, signedIn: false, plan: '', folder: used, folders }
  // Claude Code would make a folder that is gone again.
  if (!program || (signIn && !folders.includes(signIn))) return state
  try {
    const child = start(program, ['auth', 'status'], await folder(), signIn)
    child.stdin.end()
    const { out } = await within(child, collect(child), STATUS_MS)
    return { ...state, ...readClaudeStatus(out) }
  } catch {
    return state
  }
}

const folderOf = (value: unknown): string => (isClaudeFolder(value) ? value : '')

/** Whether Claude Code is here and signed in. Asked often, so an answer lasts a while. */
export function claudeState(fresh = false, chosen?: unknown): Promise<ClaudeState> {
  const signIn = folderOf(chosen)
  const age = known?.signIn === signIn ? Date.now() - known.at : Infinity
  if (!known || fresh || age > (known.ready ? KEEP_READY_MS : KEEP_MISSING_MS)) {
    const mine = { at: Date.now(), ready: false, signIn, state: look(signIn) }
    known = mine
    void mine.state.then((s) => (mine.ready = s.signedIn))
  }
  return known.state
}

interface Spare {
  key: string
  child: ChildProcessWithoutNullStreams
  ended: Promise<Ended>
  timer: ReturnType<typeof setTimeout>
}
let spare: Spare | null = null

function dropSpare(): void {
  if (!spare) return
  clearTimeout(spare.timer)
  spare.child.kill()
  spare = null
}

function takeSpare(key: string): Spare | null {
  if (!spare || spare.key !== key) return null
  const taken = spare
  clearTimeout(taken.timer)
  spare = null
  return taken.child.exitCode === null && !taken.child.killed ? taken : null
}

function keepSpare(key: string, begin: () => ChildProcessWithoutNullStreams): void {
  dropSpare()
  const child = begin()
  const ended = collect(child)
  ended.catch(() => undefined)
  spare = { key, child, ended, timer: setTimeout(dropSpare, SPARE_MS) }
}

export async function askClaude(params: AiClaudeParams): Promise<string> {
  const { model, instruction, text, soon } = params ?? {}
  if (!isClaudeModel(model) || typeof instruction !== 'string' || typeof text !== 'string')
    throw new Error('Choose a model for the AI service in Settings.')
  if (instruction.length > 8000 || text.length > MAX_CHARS)
    throw new Error('That is too much text for the AI service. Try a shorter selection.')
  const program = await find()
  if (!program) throw new Error('Claude Code is not on this computer. Install it first.')
  const signIn = folderOf(params.folder)
  if (signIn && !(await signIns()).includes(signIn))
    throw new Error(
      'The sign-in that you chose for Claude Code is gone. Choose another in Settings.',
    )
  const cwd = await folder()
  const args = claudeArgs(model, instruction)
  const begin = () => start(program, args, cwd, signIn)
  // Another proxy, program or sign-in needs another process.
  const key = JSON.stringify([program, proxyForPrograms(), signIn, args])
  const ready = soon ? takeSpare(key) : null
  const child = ready?.child ?? begin()
  const ended = ready?.ended ?? collect(child)
  child.stdin.end(claudeQuestion(text))
  if (soon) keepSpare(key, begin)

  let said: Ended
  try {
    said = await within(child, ended, ANSWER_MS)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('The AI service took')) throw error
    throw new Error('Could not start Claude Code. Check that it works in a terminal.', {
      cause: error,
    })
  }
  const answer = readClaude(said.out)
  if (answer && !answer.failed && answer.text) return answer.text
  // What it says can have the text of the person in it, so only a fixed reason goes on.
  if (answer?.failed) known = null
  throw new Error(claudeProblem(answer?.text || said.err))
}

export function stopClaude(): void {
  dropSpare()
  for (const child of running) child.kill()
}
