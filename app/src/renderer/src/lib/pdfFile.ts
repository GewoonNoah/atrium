import {
  getDocument,
  PasswordResponses,
  PDFWorker,
  TextLayer,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import Worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker'

/** Opens a whole PDF, to draw its pages (PdfPages.tsx). */

export { TextLayer, type PDFDocumentProxy }

export interface OpenPdf {
  ready: Promise<PDFDocumentProxy>
  close: () => void
}

/** `ask` gets the password of a file that has one; `wrong` after one that did not open it. */
export function openPdf(
  blob: Blob,
  ask: (give: (password: string) => void, wrong: boolean) => void,
): OpenPdf {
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
      // (pdf-scans.mts).
      useWasm: false,
      wasmUrl: '/assets/',
      verbosity: 0,
    })
    return new Promise((done, fail) => {
      task!.onPassword = (give: (password: string) => void, reason: number) =>
        ask(give, reason === PasswordResponses.INCORRECT_PASSWORD)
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
