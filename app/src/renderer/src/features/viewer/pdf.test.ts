import { describe, expect, it } from 'vitest'
import { asPdf, framesPdf, linkBoxes, MOST_PIXELS, pixelScale } from './pdf'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'

describe('asPdf', () => {
  it('gives the reader nothing but a PDF', async () => {
    expect((await asPdf(new Blob(['%PDF-1.7 …']))).type).toBe('application/pdf')
    await expect(asPdf(new Blob(['<script>']))).rejects.toThrow()
  })
})

describe('framesPdf', () => {
  it('draws the pages itself on an iPhone and iPad, also when Safari says it has a reader', () => {
    expect(framesPdf({ userAgent: IPHONE, maxTouchPoints: 5, pdfViewerEnabled: true })).toBe(false)
    expect(framesPdf({ userAgent: MAC, maxTouchPoints: 5, pdfViewerEnabled: true })).toBe(false)
  })
  it('follows what other browsers say', () => {
    expect(framesPdf({ userAgent: MAC, maxTouchPoints: 0, pdfViewerEnabled: true })).toBe(true)
    expect(framesPdf({ userAgent: 'Android', maxTouchPoints: 5, pdfViewerEnabled: false })).toBe(
      false,
    )
    expect(framesPdf({ userAgent: 'Old', maxTouchPoints: 0 })).toBe(true)
  })
})

describe('pixelScale', () => {
  const a4 = { width: 595, height: 842 }
  it('is sharp on the screen', () => expect(pixelScale(a4, 390, 3)).toBeCloseTo(1170 / 595))
  it('stays within the memory of a phone', () => {
    const scale = pixelScale(a4, 390 * 5, 3)
    expect(scale * a4.width * scale * a4.height).toBeCloseTo(MOST_PIXELS)
  })
})

describe('linkBoxes', () => {
  const page = {
    width: 200,
    height: 400,
    convertToViewportPoint: (x: number, y: number) => [x, 400 - y],
  }
  it('puts a link where it is on the page', () => {
    expect(linkBoxes([{ url: 'https://example.com/', rect: [20, 300, 120, 320] }], page)).toEqual([
      {
        url: 'https://example.com/',
        box: { left: '10%', top: '20%', width: '50%', height: '5%' },
      },
    ])
  })
  it('leaves out everything else', () => {
    const rect = [0, 0, 1, 1]
    expect(
      linkBoxes([{ rect }, { url: 'javascript:alert(1)', rect }, { url: 'https://a.nl' }], page),
    ).toEqual([])
  })
})
