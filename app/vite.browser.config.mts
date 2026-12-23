import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { i18n } from './i18n/plugin.mts'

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
const HEAD = [
  '<meta name="robots" content="noindex" />',
  '<meta name="theme-color" content="#ffffff" />',
  '<meta name="mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-title" content="Atrium" />',
  '<link rel="icon" type="image/svg+xml" href="/src/components/atrium.svg" />',
]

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
        handler: (html) => html.replace('<!--csp-->', HEAD.join('\n    ')),
      },
    },
    {
      name: 'atrium-web-install',
      apply: 'build',
      generateBundle() {
        for (const { fileName, source } of [manifest, touchIcon, ...icons])
          this.emitFile({ type: 'asset', fileName, source })
      },
      // After Vite, which would look for these files in the source.
      transformIndexHtml: {
        order: 'post',
        handler: (_html, { bundle }) => [
          // Which build this is (src/lib/webUpdate.ts). The names have the content of the files in them.
          {
            tag: 'meta',
            attrs: {
              name: 'atrium-build',
              content: `${buildId(Object.keys(bundle ?? {}))} ${Date.now()}`,
            },
          },
          { tag: 'link', attrs: { rel: 'manifest', href: `/${manifest.fileName}` } },
          { tag: 'link', attrs: { rel: 'apple-touch-icon', href: `/${touchIcon.fileName}` } },
        ],
      },
    },
  ],
  define: { 'import.meta.env.VITE_ATRIUM_WEB': 'true' },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@': resolve(__dirname, 'src/renderer/src'),
    },
  },
  build: { outDir: resolve(__dirname, 'out-web'), emptyOutDir: true, target: 'es2022' },
})
