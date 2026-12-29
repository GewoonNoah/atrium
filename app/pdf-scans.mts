import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

/**
 * Scans in a PDF, for a page that may not run WebAssembly (lib/pdfFile.ts). The reader asks for them
 * by a fixed name; here they get one with their content in it, like everything in /assets.
 */
export const scans = ['jbig2', 'openjpeg'].map((kind) => {
  const asked = `${kind}_nowasm_fallback.js`
  const source = readFileSync(resolve(__dirname, 'node_modules/pdfjs-dist/wasm', asked))
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 8)
  return { asked, fileName: `assets/pdf-${kind}-${hash}.js`, source }
})

/** For the worker of the reader: the names to ask for. */
export const scanNames: Plugin = {
  name: 'atrium-pdf-scan-names',
  apply: 'build',
  transform(code: string, id: string) {
    if (!/pdf\.worker\.min\.mjs/.test(id)) return
    for (const { asked, fileName } of scans) {
      if (!code.includes(asked)) throw new Error(`The PDF reader does not ask for ${asked}`)
      code = code.replace(asked, fileName.replace('assets/', ''))
    }
    return { code, map: null }
  },
}

/** For the page: the files themselves. */
export const scanFiles: Plugin = {
  name: 'atrium-pdf-scan-files',
  apply: 'build',
  generateBundle() {
    for (const { fileName, source } of scans) this.emitFile({ type: 'asset', fileName, source })
  },
}
