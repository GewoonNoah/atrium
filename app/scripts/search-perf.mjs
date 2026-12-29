// Run against the default heavy seed. The demo core copies it before opening the database.
import { resolve } from 'node:path'
import { launch } from './drive.mjs'
import { measureSearch } from './fixtures/search.mjs'

const source = process.argv[2]
if (!source) throw new Error('usage: node scripts/search-perf.mjs <heavy seed directory>')
const p = await launch({
  port: Number(process.env.PERF_PORT ?? 9347),
  env: { ATRIUM_DEMO_COPY: resolve(source) },
  args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
})
try {
  await p.size(1440, 900)
  await p.waitFor("document.querySelector('.inbox-list .row-name')", 30000)
  await p.key('k', process.platform === 'darwin' ? 4 : 2)
  await measureSearch(p)
} finally {
  await p.close()
}
