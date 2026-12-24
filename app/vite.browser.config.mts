import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import react from '@vitejs/plugin-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { build, defineConfig, type HtmlTagDescriptor, type Rollup } from 'vite'
import { i18n } from './i18n/plugin.mts'
import { LogoLoading } from './src/renderer/src/components/LogoLoading'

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
/** Makes Atrium an app of its own on the home screen of a phone. */
const manifest = named(
  'atrium',
  'webmanifest',
  JSON.stringify({
    id: '/',
    name: 'Atrium',
    short_name: 'Atrium',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: icons.map(({ size, fileName }) => ({
      src: `/${fileName}`,
      sizes: `${size}x${size}`,
      type: 'image/png',
      purpose: 'any maskable',
    })),
  }),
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

/** src/web/start.ts in one file. Taken out of the app it would wait for half of the app. */
async function startScript() {
  const built = (await build({
    configFile: false,
    logLevel: 'warn',
    resolve: { alias },
    build: {
      write: false,
      target: 'es2022',
      rollupOptions: {
        input: resolve(__dirname, 'src/renderer/src/web/start.ts'),
        output: { format: 'iife' },
      },
    },
  })) as Rollup.RollupOutput
  return named('start', 'js', built.output[0].code)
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
  const files: Record<string, string[]> = { all: [start.fileName] }
  for (const file of Object.values(bundle)) {
    if (!/\.(js|css|svg)$|-latin-wght-normal-[\w-]+\.woff2$/.test(file.fileName)) continue
    if (file.fileName === start.fileName) continue
    ;(files[languageOf(file) ?? 'all'] ??= []).push(file.fileName)
  }
  for (const list of Object.values(files)) list.sort()
  return named('files', 'json', JSON.stringify(files))
}

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@': resolve(__dirname, 'src/renderer/src'),
}
let start: ReturnType<typeof named>
let kept: ReturnType<typeof named>

const HEAD = [
  '<meta name="robots" content="noindex" />',
  '<meta name="theme-color" content="#ffffff" />',
  '<meta name="mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-title" content="Atrium" />',
  '<link rel="icon" type="image/svg+xml" href="/src/components/atrium.svg" />',
]

/** What the page shows until the scripts are there. React puts the app in its place. */
const START = `<div class="page-start"><div class="stage">${renderToStaticMarkup(createElement(LogoLoading))}</div></div>`

/**
 * Atrium in the browser: the renderer, started by src/web instead of by the desktop app. The
 * sync server serves the result (ATRIUM_SYNC_WEB) with its own content security policy. It only
 * serves "/", "/sw.js" and "/assets/*", so nothing else may come out of this.
 */
export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  publicDir: resolve(__dirname, 'src/renderer/web-public'),
  plugins: [
    i18n(),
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
        start = await startScript()
      },
      generateBundle() {
        for (const { fileName, source } of [start, manifest, touchIcon, ...icons])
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
                content: `${buildId([start.fileName, ...Object.keys(bundle ?? {})])} ${Date.now()}`,
              },
            },
            { tag: 'meta', attrs: { name: 'atrium-files', content: `/${kept.fileName}` } },
            // Next to the app instead of after it: what connects, and the page around the app.
            { tag: 'script', attrs: { async: true, src: `/${start.fileName}` } },
            ...Object.values(bundle ?? {})
              .filter((c) => c.type === 'chunk' && c.name === 'WebApp')
              .flatMap((c) => [...needs(bundle ?? {}, c.fileName)])
              .map((file) => ({
                tag: 'link',
                attrs: { rel: 'modulepreload', crossorigin: true, href: `/${file}` },
              })),
            { tag: 'link', attrs: { rel: 'manifest', href: `/${manifest.fileName}` } },
            { tag: 'link', attrs: { rel: 'apple-touch-icon', href: `/${touchIcon.fileName}` } },
          ]
          // After the styles: with few connections the scripts would hold those up, and the logo too.
          return tags.map((tag) => ({ ...tag, injectTo: 'head' }))
        },
      },
    },
    {
      name: 'atrium-web-pack',
      apply: 'build',
      // The sync server gives these copies to every browser that takes them (syncserver/web.go).
      writeBundle({ dir }) {
        writeFileSync(join(dir ?? '', kept.fileName), kept.source)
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
  define: { 'import.meta.env.VITE_ATRIUM_WEB': 'true' },
  resolve: { alias },
  build: {
    outDir: resolve(__dirname, 'out-web'),
    emptyOutDir: true,
    target: 'es2022',
  },
})
