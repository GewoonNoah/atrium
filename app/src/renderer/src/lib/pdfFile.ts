import { getDocument, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import Worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker'

/** Opens a whole PDF, to draw its pages where the browser has no reader for them (PdfPages.tsx). */

export type { PDFDocumentProxy }

export interface OpenPdf {
  ready: Promise<PDFDocumentProxy>
  close: () => void
}

export function openPdf(blob: Blob): OpenPdf {
  // Not the one of pdfPage.ts: a file that closes there would take this one with it.
  const port = new Worker()
  const worker = PDFWorker.create({ port })
  let task: ReturnType<typeof getDocument> | undefined
  let closed = false
  const open = async (): Promise<PDFDocumentProxy> => {
    const data = new Uint8Array(await blob.arrayBuffer())
    if (closed) throw new Error('Closed')
    task = getDocument({
      data,
      worker,
      // The page may not run WebAssembly. Scans are read by scripts that the build puts there
      // (vite.browser.config.mts).
      useWasm: false,
      wasmUrl: '/assets/',
      verbosity: 0,
    })
    return new Promise((done, fail) => {
      task!.onPassword = () =>
        fail(new Error('This file has a password. Save it to open it in another app.'))
      task!.promise.then(done, () => fail(new Error('Atrium could not read this file.')))
    })
  }
  return {
    ready: open(),
    close: () => {
      closed = true
      void Promise.resolve(task?.destroy())
        .catch(() => undefined)
        .then(() => {
          worker.destroy()
          port.terminate()
        })
    },
  }
}
