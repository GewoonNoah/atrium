import console from 'node:console'
import process from 'node:process'

/** Run the same queries on both clients. PERF_JSON also prints samples for combining runs. */
export async function measureSearch(p) {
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
  if (process.env.PERF_JSON) console.log(JSON.stringify(times))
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
}
