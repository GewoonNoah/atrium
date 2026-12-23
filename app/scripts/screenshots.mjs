// Makes the README screenshots (light and dark) from the demo core into ../docs/images.
// Needs a build (npm run build) and the core (make core).
//   node scripts/screenshots.mjs        ATRIUM_OUT=out-x for a build in another folder
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './drive.mjs'

const target = join(dirname(fileURLToPath(import.meta.url)), '../../docs/images')
mkdirSync(target, { recursive: true })

const page = await launch({ port: Number(process.env.ATRIUM_PORT ?? 9334) })
try {
  await page.size(1440, 900)
  await page.waitFor(`document.querySelector('.inbox-list .row-name')`, 30_000)
  await page.click('.inbox-list .row', 'Sanne')
  await page.waitFor(`document.querySelector('textarea[aria-label="Message"]')`)
  // No banner about connecting or a restarting core in a README picture.
  await page.waitFor(
    `!/starting again|Reconnecting|Connecting/.test(document.body.innerText)`,
    20_000,
  )
  for (const theme of ['light', 'dark']) {
    // Through the button, so accent and links follow the theme too.
    if ((await page.evaluate(`document.documentElement.dataset.theme`)) !== theme) {
      await page.click('.rail button', 'More')
      await page.click('.rail .menu-item', 'mode')
    }
    await page.waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`)
    // The last click left the pointer over a chat, which then shows its buttons.
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
    await page.evaluate(`document.fonts.ready.then(() => true)`)
    await page.sleep(500)
    const file = join(target, `inbox-${theme}.png`)
    await page.screenshot(file)
    console.log(`saved ${file}`)
  }
  if (page.problems.length)
    console.warn(`console problems: ${page.problems.slice(0, 3).join(' | ')}`)
} finally {
  await page.close()
}
