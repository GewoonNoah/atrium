/** The most pixels of one page. A phone closes Atrium when its pictures take too much memory. */
export const MOST_PIXELS = 8_000_000

export interface Size {
  width: number
  height: number
}

/** How large a page is drawn: sharp at this width on the screen, within what a phone can keep. */
export function pixelScale(page: Size, width: number, density: number): number {
  const sharp = (width * Math.min(density || 1, 3)) / page.width
  return Math.min(sharp, Math.sqrt(MOST_PIXELS / (page.width * page.height)))
}

export interface LinkBox {
  url: string
  box: { left: string; top: string; width: string; height: string }
}

interface PageSize extends Size {
  convertToViewportPoint: (x: number, y: number) => unknown[]
}

/** Where the links to websites and addresses are, as parts of the page. */
export function linkBoxes(annotations: unknown[], page: PageSize): LinkBox[] {
  const found: LinkBox[] = []
  for (const it of annotations as { url?: unknown; rect?: unknown }[]) {
    if (typeof it.url !== 'string' || !/^(https?:|mailto:|tel:)/i.test(it.url)) continue
    if (!Array.isArray(it.rect) || it.rect.length !== 4) continue
    const [x1, y1, x2, y2] = it.rect as [number, number, number, number]
    const [ax, ay] = page.convertToViewportPoint(x1, y1) as [number, number]
    const [bx, by] = page.convertToViewportPoint(x2, y2) as [number, number]
    const part = (value: number, all: number): string => `${(value / all) * 100}%`
    found.push({
      url: it.url,
      box: {
        left: part(Math.min(ax, bx), page.width),
        top: part(Math.min(ay, by), page.height),
        width: part(Math.abs(bx - ax), page.width),
        height: part(Math.abs(by - ay), page.height),
      },
    })
  }
  return found
}

export const isPdf = (name: string): boolean => /\.pdf$/i.test(name)

/** Only what is a PDF gets a reader. Anything else could be a page that runs. */
export async function asPdf(blob: Blob): Promise<Blob> {
  // Some programs write a few bytes before the header; readers accept it within the first 1 kB.
  const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer())
  if (!new TextDecoder('latin1').decode(head).includes('%PDF-'))
    throw new Error('Atrium could not read this file.')
  return new Blob([blob], { type: 'application/pdf' })
}

/**
 * Does a PDF in a frame show here, to print it or search in it? On an iPhone or iPad it stays white or stops after the first
 * page, whatever the browser says about it. Android has no reader in the page and says so.
 */
export function framesPdf({
  userAgent,
  maxTouchPoints,
  pdfViewerEnabled,
}: Partial<Navigator> = navigator): boolean {
  // An iPad says that it is a Mac.
  const apple =
    /iPhone|iPad|iPod/.test(userAgent ?? '') ||
    (/Macintosh/.test(userAgent ?? '') && (maxTouchPoints ?? 0) > 1)
  return !apple && pdfViewerEnabled !== false
}
