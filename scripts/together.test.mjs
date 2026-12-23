import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse, together } from './together.mjs'

test('a command can have = signs of its own', () => {
  assert.deepEqual(parse('core=GOOS=linux go build'), {
    name: 'core',
    command: 'GOOS=linux go build',
  })
  for (const wrong of ['npm test', '=npm test', 'test= ']) assert.throws(() => parse(wrong))
})

test('all commands run to their end, and one that fails is named', async () => {
  const seen = []
  const failed = await together(
    ['bad=echo wrong >&2; exit 3', 'pipe=false | cat', 'good=sleep 0.3; echo fine'],
    (text) => seen.push(text),
  )
  assert.deepEqual(failed.sort(), ['bad', 'pipe'])
  const all = seen.join('\n')
  assert.match(all, /wrong\n\n::error::bad: failed with code 3/)
  assert.match(all, /::group::good: ok in .*\nfine/)
})

test('they run side by side', async () => {
  // Each waits for a file of the other, so one after another would never end.
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'together-'))
  const meet = (mine, other) =>
    `cd '${dir}'; touch ${mine}; for _ in $(seq 100); do [ -e ${other} ] && exit 0; sleep 0.05; done; exit 1`
  try {
    assert.deepEqual(await together([`a=${meet('a', 'b')}`, `b=${meet('b', 'a')}`], () => {}), [])
  } finally {
    rmSync(dir, { recursive: true })
  }
})
