import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('each background build reports its own log and status to a later step', () => {
  const script = fileURLToPath(new URL('./background.sh', import.meta.url))
  const temp = mkdtempSync(join(tmpdir(), 'mac build '))
  const step = (...args) =>
    spawnSync('bash', [script, ...args], {
      env: { ...process.env, RUNNER_TEMP: temp },
      encoding: 'utf8',
      timeout: 5000,
    })
  try {
    assert.equal(step('start', 'one', 'echo', 'first job').status, 0)
    assert.equal(step('start', 'two', 'bash', '-c', 'echo second >&2; exit 3').status, 0)
    const second = step('finish', 'two')
    assert.equal(second.status, 3)
    assert.equal(second.stdout.trim(), 'second')
    const first = step('finish', 'one')
    assert.equal(first.status, 0)
    assert.equal(first.stdout.trim(), 'first job')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
