import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import react from '@vitejs/plugin-react'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { build, type Rollup } from 'vite'

/**
 * The page for search engines and for links in a chat: front.html, next to index.html. The sync
 * server gives it on the one address that may be found (ATRIUM_SYNC_PUBLIC, docs/web.md), and puts
 * that address in place of ADDRESS. It is the same page, with more about Atrium in it.
 */

const ADDRESS = '{{address}}'
const TITLE = 'Atrium: one inbox for WhatsApp, Signal, Slack and your mail'
const ABOUT =
  'Free, open source inbox for WhatsApp, Telegram, Signal, Instagram, Slack, Gmail and more. For Mac, Windows and Linux. Your messages stay on your own computer.'
const REPO = 'https://github.com/IAMichan/Atrium'

/** What says something without styles or scripts. Of the rest only the text stays. */
const KEPT = new Set('main section nav footer h1 h2 h3 p ul li dl dt dd a small b'.split(' '))

/** The words and links of a page that React wrote, without what is only there to look at. */
export function wordsOf(html: string): string {
  let out = ''
  /** The tags that are open. `quiet` counts for everything inside. */
  const open: { name: string; quiet: boolean }[] = []
  for (const [part, end, name = '', attrs = ''] of html.matchAll(
    /<(\/?)([a-z][\w-]*)((?:[^>"]|"[^"]*")*)>|[^<]+/gi,
  )) {
    const quiet = open.at(-1)?.quiet ?? false
    if (!name) {
      if (!quiet) out += part
      continue
    }
    if (end) {
      open.pop()
      if (!quiet) out += KEPT.has(name) ? `</${name}>` : ' '
      continue
    }
    // The group is the inbox with sample chats: nobody searches for those.
    const hidden = quiet || /aria-hidden="true"|role="group"/.test(attrs) || name === 'button'
    if (!hidden && KEPT.has(name)) out += `<${name}${/ href="[^"]*"/.exec(attrs)?.[0] ?? ''}>`
    // React closes a tag without content like this, and writes an end for every other one.
    if (!attrs.endsWith('/')) open.push({ name, quiet: hidden })
  }
  return out.replace(/\s+/g, ' ')
}

/** The page about Atrium, as React writes it without a browser. */
async function landing(alias: Record<string, string>): Promise<string> {
  const built = (await build({
    configFile: false,
    logLevel: 'warn',
    plugins: [
      {
        // The logos have no words, and would bring half of the app along.
        name: 'atrium-no-logos',
        enforce: 'pre',
        resolveId: (id) =>
          /components\/(NetworkBadge|Logo)$/.test(id) ? '\0atrium-no-logos' : undefined,
        load: (id) =>
          id === '\0atrium-no-logos'
            ? 'export const NetworkBadge = () => null; export const Logo = () => null'
            : undefined,
      },
      react(),
    ],
    resolve: { alias },
    build: {
      write: false,
      ssr: resolve(__dirname, 'src/renderer/src/web/landing/Landing.tsx'),
      target: 'es2022',
    },
  })) as Rollup.RollupOutput
  // Inside this folder, so that it finds the same React as the lines below.
  const folder = mkdtempSync(resolve(__dirname, 'node_modules/.atrium-front-'))
  try {
    const file = join(folder, 'landing.mjs')
    writeFileSync(file, built.output[0].code)
    const { Landing } = (await import(pathToFileURL(file).href)) as {
      Landing: ComponentType<{ onSignIn: () => void }>
    }
    return renderToStaticMarkup(createElement(Landing, { onSignIn: () => undefined }))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/** What Atrium is, in the words of schema.org. */
const facts = (picture: string) => ({
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': `${ADDRESS}/#website`,
      name: 'Atrium',
      url: `${ADDRESS}/`,
      inLanguage: 'en',
    },
    {
      '@type': 'SoftwareApplication',
      '@id': `${ADDRESS}/#app`,
      name: 'Atrium',
      description: ABOUT,
      url: `${ADDRESS}/`,
      image: `${ADDRESS}/${picture}`,
      applicationCategory: 'CommunicationApplication',
      operatingSystem: 'macOS, Windows, Linux',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
      license: 'https://www.gnu.org/licenses/agpl-3.0.html',
      downloadUrl: `${REPO}/releases`,
      sameAs: REPO,
    },
  ],
})

export async function frontPage(
  index: string,
  { picture, alias }: { picture: string; alias: Record<string, string> },
): Promise<string> {
  const property = (name: string, content: string) =>
    `<meta property="${name}" content="${content}" />`
  const head = [
    `<meta name="description" content="${ABOUT}" />`,
    `<link rel="canonical" href="${ADDRESS}/" />`,
    property('og:type', 'website'),
    property('og:site_name', 'Atrium'),
    property('og:locale', 'en_US'),
    property('og:url', `${ADDRESS}/`),
    property('og:title', TITLE),
    property('og:description', ABOUT),
    property('og:image', `${ADDRESS}/${picture}`),
    property('og:image:type', 'image/jpeg'),
    property('og:image:width', '1200'),
    property('og:image:height', '630'),
    property('og:image:alt', 'Come in. Everyone is here. A row of arches with a courtyard behind.'),
    '<meta name="twitter:card" content="summary_large_image" />',
    // Data and not a script, so the content security policy has nothing to say about it.
    `<script type="application/ld+json">${JSON.stringify(facts(picture))}</script>`,
  ].join('\n    ')
  const text = wordsOf(await landing(alias))
  if (!/<h1>.+<\/h1>.+<\/footer>/.test(text)) throw new Error('The page about Atrium has no words')
  const words = `<noscript><div style="position:fixed;inset:0;overflow:auto;padding:24px;background:Canvas;color:CanvasText">${text}<p>To sign in, Atrium needs JavaScript. Turn it on for this page and open it again.</p></div></noscript>`
  let page = index
  const swap = (what: RegExp, by: string) => {
    if (!what.test(page)) throw new Error(`index.html has no ${what}`)
    page = page.replace(what, () => by)
  }
  swap(/\s*<meta name="robots" content="noindex" \/>/, '')
  swap(/<meta name="description"[^>]*>/, head)
  swap(/<title>.*?<\/title>/, `<title>${TITLE}</title>`)
  swap(/<noscript>.*?<\/noscript>/s, words)
  return page
}
