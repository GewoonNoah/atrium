import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants, crc32, deflateSync, gzipSync } from 'node:zlib'
import react from '@vitejs/plugin-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { build, defineConfig, type HtmlTagDescriptor, type Rollup } from 'vite'
import { frontPage } from './front.mts'
import { fonts } from './fonts.mts'
import { i18n } from './i18n/plugin.mts'
import { LogoLoading } from './src/renderer/src/components/LogoLoading'
import { PICTURE, pictureFile, SCREENS, sizesOf } from './src/renderer/src/web/startScreen'

/** The name of a file in /assets, with its content in it: those are kept for a year. */
const named = (name: string, ending: string, source: string | Buffer) => ({
  fileName: `assets/${name}-${createHash('sha256').update(source).digest('hex').slice(0, 8)}.${ending}`,
  source,
})
const buildId = (files: string[]) =>
  createHash('sha256').update(files.sort().join()).digest('hex').slice(0, 12)
const icon = (size: number) =>
  named(
    `icon-${size}`,
    'png',
    readFileSync(resolve(__dirname, `src/renderer/web-icons/icon-${size}.png`)),
  )
const touchIcon = icon(180)
const icons = [192, 512].map((size) => ({ size, ...icon(size) }))
/** Under a link to the page in a chat (front.mts). */
const sharePicture = named(
  'share',
  'jpg',
  readFileSync(resolve(__dirname, 'src/renderer/web-icons/share.jpg')),
)
const ABOUT = 'One calm inbox for all your chats and mail.'
/** Makes Atrium an app of its own on the home screen of a phone. */
const manifestOf = (colour: string) =>
  JSON.stringify({
    id: '/',
    name: 'Atrium',
    short_name: 'Atrium',
    description: ABOUT,
    lang: 'en',
    categories: ['social', 'productivity'],
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: colour,
    theme_color: colour,
    // Android, and Edge on Windows, then show Atrium in their share menu. sw.js takes the form.
    share_target: {
      action: '/share',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [
          {
            name: 'files',
            accept: ['image/*', 'video/*', 'audio/*', 'text/*', 'application/*', '*/*'],
          },
        ],
      },
    },
    icons: icons.map(({ size, fileName }) => ({
      src: `/${fileName}`,
      sizes: `${size}x${size}`,
      type: 'image/png',
      purpose: 'any maskable',
    })),
  })
/** The page in every theme (styles/tokens.css), the standard light one first. */
const colours = [
  ...new Set(
    readFileSync(resolve(__dirname, 'src/renderer/src/styles/tokens.css'), 'utf8').match(
      /(?<=--bg: )#[0-9a-f]{6}(?=;)/g,
    ),
  ),
]
/** One for each colour, with the same name up to that colour: look.ts takes the one of your theme. */
const manifestName = named('atrium', '', colours.map(manifestOf).join()).fileName.slice(0, -1)
const manifests = colours.map((colour) => ({
  fileName: `${manifestName}-${colour.slice(1)}.webmanifest`,
  source: manifestOf(colour),
}))

/** A picture of one colour: a few hundred bytes, whatever its size. */
function plainPicture(colour: string, size: string): Buffer {
  const [width = 0, height = 0] = size.split('x').map(Number)
  const part = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([1, 3], 8) // one bit for each pixel, which all have the first colour of the palette
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    part('IHDR', header),
    part('PLTE', Buffer.from(colour.slice(1), 'hex')),
    part('IDAT', deflateSync(Buffer.alloc((Math.ceil(width / 8) + 1) * height), { level: 9 })),
    part('IEND', Buffer.alloc(0)),
  ])
}
const pictures = (['light', 'dark'] as const).flatMap((scheme) =>
  SCREENS.flatMap((screen) => Object.values(sizesOf(screen))).map((size) => ({
    fileName: pictureFile(scheme, size),
    source: plainPicture(PICTURE[scheme], size),
  })),
)

/** A script and everything it cannot start without. */
function needs(bundle: Rollup.OutputBundle, file: string, found = new Set<string>()): Set<string> {
  const chunk = bundle[file]
  if (chunk?.type === 'chunk' && !found.has(file)) {
    found.add(file)
    for (const next of chunk.imports) needs(bundle, next, found)
  }
  return found
}

/** A script of src/web in one file. Taken out of the app it would wait for half of the app. */
async function ownScript(name: string, file: string) {
  const built = (await build({
    configFile: false,
    logLevel: 'warn',
    resolve: { alias },
    build: {
      write: false,
      target: 'es2022',
      rollupOptions: {
        input: resolve(__dirname, `src/renderer/src/web/${file}.ts`),
        output: { format: 'iife' },
      },
    },
  })) as Rollup.RollupOutput
  return named(name, 'js', built.output[0].code)
}

/** Texts and emoji names that only one language needs. */
const ONE_LANGUAGE =
  /\/(?:locales(?=\/\w+\.json)|emojibase-data(?=\/\w+\/(?:compact|messages)\.json))\/(\w+)/
const languageOf = (file: Rollup.OutputAsset | Rollup.OutputChunk): string | undefined =>
  file.type === 'chunk'
    ? file.moduleIds.map((id) => ONE_LANGUAGE.exec(id.replaceAll('\\', '/'))?.[1]).find(Boolean)
    : undefined

/**
 * What the service worker keeps so that the next visit opens without the network (sw.js), by the
 * language that needs it. Letters of other alphabets and the icons stay out: few ever need those.
 */
function keptFiles(bundle: Rollup.OutputBundle) {
  const files: Record<string, string[]> = { all: [start.fileName, look.fileName] }
  for (const file of Object.values(bundle)) {
    if (!/\.(js|css|svg)$|-latin-wght-normal-[\w-]+\.woff2$/.test(file.fileName)) continue
    if (file.fileName === start.fileName || file.fileName === look.fileName) continue
    // The PDF reader is 2 MB, and only for a chat with a PDF of which nobody saw the first page yet.
    if (/\/pdf[\w.]*-[\w-]+\.js$/.test(file.fileName)) continue
    ;(files[languageOf(file) ?? 'all'] ??= []).push(file.fileName)
  }
  for (const list of Object.values(files)) list.sort()
  return named('files', 'json', JSON.stringify(files))
}

/**
 * Scans in a PDF, for a page that may not run WebAssembly (lib/pdfFile.ts). The reader asks for them
 * by a fixed name; here they get one with their content in it, like everything in /assets.
 */
const scans = ['jbig2', 'openjpeg'].map((kind) => {
  const asked = `${kind}_nowasm_fallback.js`
  const source = readFileSync(resolve(__dirname, 'node_modules/pdfjs-dist/wasm', asked))
  return { asked, ...named(`pdf-${kind}`, 'js', source) }
})
const scanNames = {
  name: 'atrium-web-scans',
  transform(code: string, id: string) {
    if (!/pdf\.worker\.min\.mjs/.test(id)) return
    for (const { asked, fileName } of scans) {
      if (!code.includes(asked)) throw new Error(`The PDF reader does not ask for ${asked}`)
      code = code.replace(asked, fileName.replace('assets/', ''))
    }
    return { code, map: null }
  },
}

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@': resolve(__dirname, 'src/renderer/src'),
}
let start: ReturnType<typeof named>
let look: ReturnType<typeof named>
let kept: ReturnType<typeof named>

const HEAD = [
  // The server says so too, for everything it has (syncserver/server.go).
  '<meta name="robots" content="noindex" />',
  // Also under a link to this page in a chat. No Open Graph picture or canonical address: those need
  // the full address of the server, which a build does not know. For the one address that may be found
  // front.mts makes another head.
  `<meta name="description" content="${ABOUT} Sign in to open yours in this browser." />`,
  '<meta name="theme-color" content="#ffffff" />',
  '<meta name="mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-title" content="Atrium" />',
  '<link rel="icon" type="image/svg+xml" href="/src/components/atrium.svg" />',
]

/** Without scripts the logo would stay for ever. */
const NO_SCRIPT =
  '<noscript><p>Atrium needs JavaScript. Turn it on for this page and open it again.</p></noscript>'

/** What the page shows until the scripts are there. React puts the app in its place. */
const START = `<div class="page-start"><div class="stage">${renderToStaticMarkup(createElement(LogoLoading))}${NO_SCRIPT}</div></div>`

/**
 * Atrium in the browser: the renderer, started by src/web instead of by the desktop app. The
 * sync server serves the result (ATRIUM_SYNC_WEB) with its own content security policy. It only
 * serves "/" (index.html, or front.html on its public address), "/sw.js" and "/assets/*", so nothing
 * else may come out of this.
 */
export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  publicDir: resolve(__dirname, 'src/renderer/web-public'),
  plugins: [
    i18n(),
    fonts(),
    react(),
    {
      name: 'atrium-web-head',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html
            .replace('<!--csp-->', HEAD.join('\n    '))
            .replace('<div id="root"></div>', `<div id="root">${START}</div>`),
      },
    },
    {
      name: 'atrium-web-install',
      apply: 'build',
      async buildStart() {
        ;[start, look] = await Promise.all([
          ownScript('start', 'start'),
          ownScript('look', 'look-first'),
        ])
      },
      generateBundle() {
        for (const { fileName, source } of [
          start,
          look,
          ...manifests,
          ...pictures,
          ...scans,
          touchIcon,
          ...icons,
          sharePicture,
        ])
          this.emitFile({ type: 'asset', fileName, source })
      },
      // After Vite, which would look for these files in the source.
      transformIndexHtml: {
        order: 'post',
        handler: (_html, { bundle }) => {
          kept = keptFiles(bundle ?? {})
          const tags: HtmlTagDescriptor[] = [
            // Which build this is (src/lib/webUpdate.ts). The names have the content of the files in them.
            {
              tag: 'meta',
              attrs: {
                name: 'atrium-build',
                content: `${buildId([start.fileName, look.fileName, ...Object.keys(bundle ?? {})])} ${Date.now()}`,
              },
            },
            { tag: 'meta', attrs: { name: 'atrium-files', content: `/${kept.fileName}` } },
            {
              tag: 'link',
              attrs: {
                rel: 'manifest',
                href: `/${manifests[0]?.fileName}`,
                'data-colours': colours.map((c) => c.slice(1)).join(' '),
              },
            },
            // Light or dark, before anything is drawn. It also picks the manifest above.
            { tag: 'script', attrs: { src: `/${look.fileName}` } },
            // Known here already, or the texts change their letters after the first picture.
            ...Object.keys(bundle ?? {})
              .filter((file) => /\/inter-latin-wght-normal-[\w-]+\.woff2$/.test(file))
              .map((file) => ({
                tag: 'link',
                attrs: {
                  rel: 'preload',
                  as: 'font',
                  type: 'font/woff2',
                  crossorigin: true,
                  href: `/${file}`,
                },
              })),
            // Next to the app instead of after it: what connects, and the page around the app.
            ...Object.values(bundle ?? {})
              .filter((c) => c.type === 'chunk' && c.name === 'WebApp')
              .flatMap((c) => [...needs(bundle ?? {}, c.fileName)])
              .map((file) => ({
                tag: 'link',
                attrs: { rel: 'modulepreload', crossorigin: true, href: `/${file}` },
              })),
            { tag: 'link', attrs: { rel: 'apple-touch-icon', href: `/${touchIcon.fileName}` } },
            // For the tab in a Safari that does not take the drawing above.
            ...icons.slice(0, 1).map(({ size, fileName }) => ({
              tag: 'link',
              attrs: {
                rel: 'icon',
                type: 'image/png',
                sizes: `${size}x${size}`,
                href: `/${fileName}`,
              },
            })),
          ]
          // After the styles: with few connections the scripts would hold those up, and the logo too.
          return [
            ...tags.map((tag) => ({ ...tag, injectTo: 'head' as const })),
            // The list of last time and the connection. After the page, which it draws in.
            {
              tag: 'script',
              attrs: { src: `/${start.fileName}` },
              injectTo: 'body' as const,
            },
          ]
        },
      },
    },
    {
      name: 'atrium-web-pack',
      apply: 'build',
      // The sync server gives these copies to every browser that takes them (syncserver/web.go).
      async writeBundle({ dir }) {
        writeFileSync(join(dir ?? '', kept.fileName), kept.source)
        const index = readFileSync(join(dir ?? '', 'index.html'), 'utf8')
        const front = await frontPage(index, { picture: sharePicture.fileName, alias })
        writeFileSync(join(dir ?? '', 'front.html'), front)
        const assets = join(dir ?? '', 'assets')
        for (const file of readdirSync(assets)) {
          if (!/\.(js|css|svg)$/.test(file)) continue
          const source = readFileSync(join(assets, file))
          if (source.length < 1024) continue
          const params = { [constants.BROTLI_PARAM_SIZE_HINT]: source.length }
          writeFileSync(join(assets, `${file}.br`), brotliCompressSync(source, { params }))
          writeFileSync(join(assets, `${file}.gz`), gzipSync(source, { level: 9 }))
        }
      },
    },
  ],
  worker: { plugins: () => [scanNames] },
  define: { 'import.meta.env.VITE_ATRIUM_WEB': 'true' },
  // Read as JSON: much faster than as a script, and every other language than English waits for it.
  json: { namedExports: false, stringify: true },
  resolve: { alias },
  build: {
    outDir: resolve(__dirname, 'out-web'),
    emptyOutDir: true,
    target: 'es2022',
  },
})
