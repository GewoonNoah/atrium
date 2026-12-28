// Run against the default heavy seed. The demo core copies it before opening the database.
import { resolve } from 'node:path'
import { launch } from './drive.mjs'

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
  await p.waitFor("document.querySelector('.palette-field input')")
  // Each query has different hits from the previous one. The palette keeps the old results
  // while a request is in flight, so looking only for the presence of a row is too early.
  const times = await p.evaluate(`(async () => {
    const field = document.querySelector('.palette-field input')
    const change = (value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const times = {}
    for (let i = 0; i < 6; i++) {
      for (const query of ['meeting', 'coffee', 'the plan', 'meeting from:sanne', 'co']) {
        change('')
        await frame()
        const words = query.replace('from:', '').split(' ')
        const ready = () => {
          const hits = [...document.querySelectorAll('.palette-message:not(.palette-mail, .palette-event)')]
          return hits.length > 0 && hits.every(h => words.every(w => h.innerText.toLowerCase().includes(w)))
        }
        const start = performance.now()
        change(query)
        while (!ready() && performance.now() - start < 3000) await frame()
        await frame()
        if (!ready()) throw Error('Missing results for ' + query)
        ;(times[query] ??= []).push(performance.now() - start)
      }
    }
    return times
  })()`)
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b)
    const mid = sorted.length / 2
    return Math.round((sorted[mid - 1] + sorted[mid]) / 2)
  }
  console.table(
    Object.entries({ ...times, overall: Object.values(times).flat() }).map(([query, values]) => ({
      query,
      searches: values.length,
      'median ms': median(values),
      'worst ms': Math.round(Math.max(...values)),
    })),
  )
} finally {
  await p.close()
}
