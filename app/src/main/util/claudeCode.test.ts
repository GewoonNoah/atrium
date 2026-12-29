import { describe, expect, it } from 'vitest'
import {
  claudeArgs,
  claudePlaces,
  claudeProblem,
  claudeQuestion,
  isClaudeModel,
  readClaude,
  readClaudeStatus,
  claudeEnv,
  isClaudeFolder,
  usedClaudeFolder,
} from './claudeCode'

describe('finding Claude Code', () => {
  it('looks for a program on Windows, never for a script that needs a shell', () => {
    const places = claudePlaces(
      'win32',
      { Path: 'C:\\Tools;"C:\\My Tools";.;', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' },
      'C:\\Users\\a',
    )
    expect(places[0]).toBe('C:\\Tools\\claude.exe')
    expect(places).toContain('C:\\My Tools\\claude.exe')
    expect(places).toContain('C:\\Users\\a\\.local\\bin\\claude.exe')
    expect(places).toContain(
      'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
    )
    expect(places.every((p) => /^C:\\.*claude\.exe$/.test(p))).toBe(true)
  })

  it('also looks in the usual folders that an app on a Mac does not have in its PATH', () => {
    const places = claudePlaces('darwin', { PATH: '/usr/bin:/bin:relative' }, '/Users/a')
    expect(places.slice(0, 3)).toEqual([
      '/usr/bin/claude',
      '/bin/claude',
      '/Users/a/.local/bin/claude',
    ])
    expect(places).toContain('/opt/homebrew/bin/claude')
    expect(places.some((p) => p.startsWith('relative'))).toBe(false)
  })
})

describe('talking with Claude Code', () => {
  it('gives it no tools and keeps the text out of the arguments', () => {
    const args = claudeArgs('haiku', 'Be brief')
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).toEqual(
      expect.arrayContaining(['--safe-mode', '--strict-mcp-config', '--no-session-persistence']),
    )
    expect(JSON.parse(claudeQuestion('one\ntwo'))).toEqual({
      type: 'user',
      message: { role: 'user', content: 'one\ntwo' },
    })
    expect(claudeQuestion('one\ntwo').trimEnd()).not.toContain('\n')
  })

  it('only knows its own models', () => {
    expect(isClaudeModel('sonnet')).toBe(true)
    expect(isClaudeModel('--help')).toBe(false)
  })

  it('takes only the name of a folder as a sign-in', () => {
    for (const name of ['.claude', '.claude-work', '.claude_2', '.claude.home'])
      expect(isClaudeFolder(name)).toBe(true)
    for (const name of ['', '.claudette', '.claude/..', '.claude-/../x', '..', '/etc', null])
      expect(isClaudeFolder(name)).toBe(false)
  })

  it('knows which sign-in Claude Code uses by itself', () => {
    const used = (dir?: string) =>
      usedClaudeFolder('darwin', { CLAUDE_CONFIG_DIR: dir }, '/Users/a')
    expect(used()).toBe('.claude')
    expect(used('/Users/a/.claude-work/')).toBe('.claude-work')
    expect(used('/Volumes/x/.claude-work')).toBe('')
    expect(
      usedClaudeFolder(
        'win32',
        { CLAUDE_CONFIG_DIR: 'C:\\Users\\a\\.claude-work' },
        'C:\\Users\\a',
      ),
    ).toBe('.claude-work')
  })

  it('starts it with the chosen sign-in, and leaves the standard one unnamed', () => {
    const work = { PATH: '/bin', CLAUDE_CONFIG_DIR: '/Users/a/.claude-work' }
    expect(claudeEnv('darwin', work, '/Users/a', '')).toEqual(work)
    expect(claudeEnv('darwin', work, '/Users/a', '.claude-work')).toEqual(work)
    expect(claudeEnv('darwin', work, '/Users/a', '.claude')).toEqual({ PATH: '/bin' })
    expect(claudeEnv('darwin', { PATH: '/bin' }, '/Users/a', '.claude-work')).toEqual(work)
  })

  it('reads the answer between the other lines', () => {
    const lines = [
      '{"type":"system","subtype":"init"}',
      'not json "result"',
      '{"type":"result","subtype":"success","is_error":false,"result":" Yes! "}',
      '',
    ]
    expect(readClaude(lines.join('\n'))).toEqual({ text: 'Yes!', failed: false })
    expect(readClaude('{"type":"result","is_error":true,"result":"Not logged in"}')).toEqual({
      text: 'Not logged in',
      failed: true,
    })
    expect(readClaude('')).toBeNull()
  })

  it('reads who is signed in, without the address', () => {
    const status = '{"loggedIn":true,"subscriptionType":"max","email":"a@example.com"}'
    expect(readClaudeStatus(status)).toEqual({ signedIn: true, plan: 'max' })
    expect(readClaudeStatus('{"loggedIn":false}')).toEqual({ signedIn: false, plan: '' })
    expect(readClaudeStatus('error')).toEqual({ signedIn: false, plan: '' })
  })

  it('says what a person can do about a problem', () => {
    expect(claudeProblem("error: unknown option '--restricted'")).toContain('too old')
    expect(claudeProblem('Not logged in · Please run /login')).toContain('claude auth login')
    expect(claudeProblem("You've hit your session limit")).toContain('limit')
    expect(claudeProblem('')).toContain('could not answer')
  })
})
