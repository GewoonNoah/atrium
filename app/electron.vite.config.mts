import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'
import { fonts } from './fonts.mts'
import { i18n } from './i18n/plugin.mts'
import { scanFiles, scanNames } from './pdf-scans.mts'
import { buildCsp } from './src/shared/csp'

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@': resolve(__dirname, 'src/renderer/src'),
}

/** Second line of defence: the strict CSP is also a header on atrium:// responses. */
function cspMeta(): Plugin {
  return {
    name: 'atrium-csp-meta',
    apply: 'build',
    transformIndexHtml: (html) =>
      html.replace(
        '<!--csp-->',
        `<meta http-equiv="Content-Security-Policy" content="${buildCsp(false)}" />`,
      ),
  }
}

/** The native speech runtime is a file next to the app; the speech process gets its path. */
function nativeSpeech(): Plugin {
  const load = /require\(`[^`]*onnxruntime_binding\.node`\)/
  return {
    name: 'atrium-native-speech',
    transform(code, id) {
      if (!/onnxruntime-node[\\/]dist[\\/]binding\.js/.test(id)) return null
      if (!load.test(code)) this.error('onnxruntime-node loads its native part in another way now.')
      const from = "process.getBuiltinModule('node:module').createRequire(process.argv[2])"
      return { code: code.replace(load, `${from}(process.argv[2])`), map: null }
    },
  }
}

export default defineConfig({
  // No node_modules are packaged: what the main process needs at run time is bundled into it.
  main: {
    plugins: [
      externalizeDepsPlugin({
        exclude: ['electron-updater', 'onnxruntime-web', 'onnxruntime-node', 'onnxruntime-common'],
      }),
      nativeSpeech(),
    ],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          speech: resolve(__dirname, 'src/main/speech/worker.ts'),
          office: resolve(__dirname, 'src/main/office/worker.ts'),
        },
      },
    },
    resolve: { alias },
  },
  preload: { plugins: [externalizeDepsPlugin()], resolve: { alias } },
  renderer: {
    build: { minify: true },
    // Leaves the browser version (vite.browser.config.mts) out of the app.
    define: { 'import.meta.env.VITE_ATRIUM_WEB': 'false' },
    // Read as JSON: much faster than as a script, and every other language than English waits for it.
    json: { namedExports: false, stringify: true },
    plugins: [i18n(), fonts(), react(), scanFiles, cspMeta()],
    worker: { plugins: () => [scanNames] },
    resolve: { alias },
  },
})
