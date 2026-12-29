import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { seqOf } from './page.mjs'
import { inServer, SERVER, serverId } from './server-id.mjs'
import { makeKey } from './sign-release.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const script = join(root, 'scripts/page.mjs')
const dir = mkdtempSync(join(tmpdir(), 'atrium-page-'))
after(() => rmSync(dir, { recursive: true, force: true }))

test('the page is signed, with its number and the server it belongs to', () => {
  const { secret, open } = makeKey()
  const zip = join(dir, 'page.zip')
  writeFileSync(zip, 'a page')
  const make = (env, ...args) =>
    spawnSync(process.execPath, [script, 'make', zip, join(dir, 'out'), ...args], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    })
  assert.equal(make({ PAGE_SIGNING_KEY: '' }, '7').status, 1)
  assert.equal(make({ PAGE_SIGNING_KEY: secret }).status, 1)
  const made = make({ PAGE_SIGNING_KEY: secret }, '7')
  assert.equal(made.status, 0, made.stderr)
  assert.ok(!`${made.stdout}${made.stderr}`.includes(secret))

  const text = readFileSync(join(dir, 'out/page.txt'), 'utf8')
  const [body, signature] = text.split('\n')
  const key = createPublicKey({ key: Buffer.from(open, 'base64'), type: 'spki', format: 'der' })
  assert.ok(verify(null, Buffer.from(`atrium-page\n${body}`), key, Buffer.from(signature, 'base64')))
  const sha256 = createHash('sha256').update('a page').digest('hex')
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64')), { server: serverId(root), seq: 7, sha256 })
  assert.equal(readFileSync(join(dir, `out/page-${sha256}.zip`), 'utf8'), 'a page')
  assert.equal(execFileSync(process.execPath, [script, 'seq'], { input: text, encoding: 'utf8' }), '7\n')
})

test('a site without a page yet counts as 0, something else is an error', () => {
  assert.equal(seqOf(''), 0)
  assert.equal(seqOf('<!doctype html>'), 0)
  assert.throws(() => seqOf('nonsense'))
  assert.throws(() => seqOf(Buffer.from('{}').toString('base64')))
})

test('only the code of the server changes its number', () => {
  const copy = join(dir, 'repo')
  for (const part of SERVER) cpSync(join(root, part), join(copy, part), { recursive: true })
  const id = serverId(copy)
  assert.match(id, /^[0-9a-f]{32}$/)
  assert.equal(id, serverId(root))
  writeFileSync(join(copy, 'core/internal/syncserver/more_test.go'), 'package syncserver')
  mkdirSync(join(copy, 'core/internal/mail'))
  writeFileSync(join(copy, 'core/internal/mail/mail.go'), 'package mail')
  assert.equal(serverId(copy), id)
  writeFileSync(join(copy, 'core/internal/syncserver/more.go'), 'package syncserver')
  assert.notEqual(serverId(copy), id)
  assert.equal(inServer('app/index.html'), false)
})
