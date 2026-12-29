// Makes the files with which a running sync server gets a new page (docs/web.md), for page.yml.
//   node scripts/page.mjs key <file>                 make a key pair, once
//   node scripts/page.mjs make <zip> <folder> <seq>  sign the page with the key in PAGE_SIGNING_KEY
//   node scripts/page.mjs seq < page.txt             the number of a page, 0 when there is none yet
// The server checks all of it in core/internal/syncserver/page.go.
import { createHash, createPrivateKey, sign } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverId } from './server-id.mjs'
import { makeKey } from './sign-release.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** page.txt: what the newest page is, and the signature of that line. */
export function pageText(info, secret) {
  if (!secret) throw new Error('PAGE_SIGNING_KEY is empty')
  const key = createPrivateKey({ key: Buffer.from(secret.trim(), 'base64'), type: 'pkcs8', format: 'der' })
  const body = Buffer.from(JSON.stringify(info)).toString('base64')
  return `${body}\n${sign(null, Buffer.from(`atrium-page\n${body}`), key).toString('base64')}\n`
}

/** A site without files may answer with a page of its own. */
export function seqOf(text) {
  if (!text.trim() || text.trimStart().startsWith('<')) return 0
  const { seq } = JSON.parse(Buffer.from(text.split('\n')[0], 'base64').toString())
  if (!Number.isSafeInteger(seq)) throw new Error('This page.txt has no number')
  return seq
}

function main([command, target, folder, number]) {
  if (command === 'key' && target) {
    const file = resolve(target)
    if (!relative(ROOT, file).startsWith('..') && !/^[a-z]:/i.test(relative(ROOT, file))) {
      throw new Error('Choose a file outside of the repository')
    }
    const { secret, open } = makeKey()
    writeFileSync(file, `${secret}\n`, { mode: 0o600, flag: 'wx' })
    console.log(`The secret key is in ${file}. Store it in your vault and as PAGE_SIGNING_KEY in the`)
    console.log('environment "page" on GitHub, then delete the file. For the server:')
    console.log(`ATRIUM_SYNC_PAGE_KEYS=${open}`)
  } else if (command === 'make' && folder && /^[1-9]\d*$/.test(number ?? '')) {
    const zip = readFileSync(target)
    const sha256 = createHash('sha256').update(zip).digest('hex')
    const info = { server: serverId(ROOT), seq: Number(number), sha256 }
    const text = pageText(info, process.env.PAGE_SIGNING_KEY)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `page-${sha256}.zip`), zip)
    writeFileSync(join(folder, 'page.txt'), text)
    writeFileSync(join(folder, 'index.html'), '<!doctype html><title>Atrium</title>Files for the sync server.\n')
    console.log(info)
  } else if (command === 'seq') {
    console.log(seqOf(readFileSync(0, 'utf8')))
  } else throw new Error('See the top of this file')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}
