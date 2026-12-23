import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { i18n } from './i18n/plugin.mts'

/** A file in assets/ whose name changes with its content, because browsers keep those for a year. */
function asset(name: string, ext: string, source: string | Buffer) {
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 10)
  return { type: 'asset' as const, fileName: `assets/${name}-${hash}.${ext}`, source }
}

// What makes Atrium an app on the home screen of a phone. An iPhone only gives notifications then.
const icon = asset('icon', 'png', readFileSync(resolve(__dirname, 'resources/icon.png')))
const manifest = asset(
  'atrium',
  'webmanifest',
  JSON.stringify({
    id: '/',
    name: 'Atrium',
    short_name: 'Atrium',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#071514',
    theme_color: '#071514',
    icons: [{ src: `/${icon.fileName}`, sizes: '256x256', type: 'image/png', purpose: 'any' }],
  }),
)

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
          html.replace(
            '<!--csp-->',
            '<meta name="robots" content="noindex" />\n    <link rel="icon" type="image/svg+xml" href="/src/components/atrium.svg" />',
          ),
      },
      generateBundle() {
        this.emitFile(icon)
        this.emitFile(manifest)
      },
    },
    {
      // After Vite looked at the links in the page: it would search for these files in the source.
      name: 'atrium-web-app',
      transformIndexHtml: {
        order: 'post',
        handler: () => [
          {
            tag: 'link',
            attrs: { rel: 'manifest', href: `/${manifest.fileName}` },
            injectTo: 'head',
          },
          {
            tag: 'link',
            attrs: { rel: 'apple-touch-icon', href: `/${icon.fileName}` },
            injectTo: 'head',
          },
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
