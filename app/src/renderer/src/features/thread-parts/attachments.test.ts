import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Attachment, LinkPreview, Message } from '@/api/types'
import { MediaTile } from '../MediaTile'
import { albumCell, AttachmentList, LinkCard } from './Attachments'
import { sendFrame } from './VideoPoster'

const setPoster = vi.fn(async () => undefined)

vi.mock('@/api/session', () => ({
  getClient: () => ({
    mediaUrl: (url: string, width?: number) => (width ? `${url}?w=${width}` : url),
    setPoster,
  }),
}))

vi.mock('@/store', () => {
  const state = { prefs: {}, messages: {}, lightbox: null }
  const useStore = (pick: (s: typeof state) => unknown) => pick(state)
  return { useStore: Object.assign(useStore, { getState: () => state, subscribe: () => () => 0 }) }
})

afterEach(() => vi.unstubAllGlobals())

const attachment = (patch: Partial<Attachment>): Attachment => ({
  id: 'x',
  kind: 'file',
  mime: '',
  name: '',
  url: '/v1/media/x',
  ...patch,
})
const away = (patch: Partial<Attachment>): Attachment =>
  attachment({ id: '', url: '', state: 'on_demand', retry_ref: 'later-1', ...patch })

const message = (attachments: Attachment[]): Message =>
  ({ id: 'm', chat_id: 'c', network: 'whatsapp', attachments }) as unknown as Message

const show = (a: Attachment): string =>
  renderToStaticMarkup(createElement(AttachmentList, { message: message([a]), open: false }))

describe('a voice message that is not here', () => {
  const voice = { kind: 'audio' as const, voice: true, duration_ms: 65_000, waveform: [500, 900] }

  it('looks like a voice message', () => {
    const html = show(away(voice))
    expect(html).toContain('voice-track')
    expect(html).toContain('aria-label="Play voice message"')
    expect(html).toContain('1:05')
    expect(html).not.toContain('<audio')
    expect(html).not.toContain('Download')
  })

  it('says why in the same shape, with another try', () => {
    const html = show(away({ ...voice, state: 'failed' }))
    expect(html).toContain('voice-track')
    expect(html).toContain('This file could not be fetched')
    expect(html).toContain('Try again')
    // Not announced each time the row scrolls into the chat again.
    expect(html).not.toContain('role="alert"')
  })

  it('offers nothing that cannot work once it is gone', () => {
    const html = show(away({ ...voice, state: 'gone', retry_ref: undefined }))
    expect(html).toContain('disabled=""')
    expect(html).toContain('This file is no longer available.')
    expect(html).not.toContain('Try again')
  })
})

describe('a file card', () => {
  const pdf = { name: 'minutes of the meeting of May 2026.pdf', size: 245_760, pages: 3 }

  it('is the same here and not here', () => {
    for (const html of [show(attachment(pdf)), show(away(pdf))]) {
      expect(html).toContain('data-type="pdf"')
      expect(html).toContain('PDF · 3 pages · 240 kB')
      expect(html).toContain('<span class="file-tail">y 2026.pdf</span>')
      expect(html).toContain('aria-label="Open minutes of the meeting of May 2026.pdf"')
    }
  })

  it('never takes the place of a photo, also while the phone is asked', () => {
    const html = show(away({ retry_ref: 'ask-1' }))
    expect(html).not.toContain('tile-coming')
    expect(html).toContain('class="file"')
    expect(html).toContain('spinner')
  })

  it('tries again with one press', () => {
    const html = show(away({ name: 'a.zip', state: 'failed' }))
    expect(html).toContain('aria-label="Try again: a.zip"')
  })

  it('says what a HEIC photo is, with Save', () => {
    const html = show(attachment({ kind: 'image', mime: 'image/heic', name: 'IMG.HEIC' }))
    expect(html).toContain('iPhone photo (HEIC)')
    expect(html).toContain('aria-label="Save IMG.HEIC"')
    expect(html).not.toContain('<img')
  })
})

describe('pictures', () => {
  it('shows a tile for one that is gone', () => {
    const html = show(away({ kind: 'image', state: 'gone', retry_ref: undefined }))
    expect(html).toContain('media-gone')
    expect(html).not.toContain('<button')
  })

  it('keeps the length on a video that is on its way', () => {
    const html = show(away({ kind: 'video', duration_ms: 42_000 }))
    expect(html).toContain('tile-coming')
    expect(html).toContain('media-waiting')
    expect(html).toContain('0:42')
  })

  it('shows the poster of a video instead of loading the video', () => {
    const video = attachment({ kind: 'video', mime: 'video/mp4', duration_ms: 42_000 })
    const tile = renderToStaticMarkup(
      createElement(MediaTile, {
        item: { attachment: video, message: message([video]) },
        label: 'Video',
        onOpen: () => undefined,
      }),
    )
    for (const html of [show(video), tile]) {
      expect(html).toMatch(/<img[^>]*src="\/v1\/media\/x\?w=\d+"/)
      expect(html).not.toContain('<video')
      expect(html).toContain('0:42')
    }
  })

  it('loops a GIF without sound, and leaves it still when motion is reduced', () => {
    const gif = attachment({ kind: 'video', mime: 'video/mp4', gif: true })
    expect(show(gif)).toMatch(/<video[^>]*muted=""[^>]*loop=""/)
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
    expect(show(gif)).not.toContain('<video')
  })

  it('shows a quiet place for a moving sticker', () => {
    const html = show(attachment({ kind: 'sticker', mime: 'video/lottie+json' }))
    expect(html).toContain('Moving sticker')
    expect(html).not.toContain('<img')
  })
})

describe('a link card', () => {
  const card = (patch: Partial<LinkPreview>): string =>
    renderToStaticMarkup(
      createElement(LinkCard, {
        preview: { url: 'https://example.com', title: 'T', image_url: '/v1/media/i', ...patch },
      }),
    )

  it('puts a small picture beside the text', () => {
    expect(card({ width: 120, height: 120 })).toContain('link-card side')
  })

  it('keeps the height of a large one', () => {
    expect(card({ width: 1200, height: 600 })).toContain('aspect-ratio:1200 / 600')
    expect(card({})).toContain('aspect-ratio:1.91')
  })
})

describe('sendFrame', () => {
  it('sends the first frame of a video once', () => {
    const jpeg = { size: 1000 }
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({ drawImage: () => undefined }),
        toBlob: (done: (b: unknown) => void) => done(jpeg),
      }),
    })
    const video = { readyState: 2, videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement
    sendFrame({ ...video, readyState: 1 } as HTMLVideoElement, 'v')
    sendFrame({ ...video, seeking: true } as HTMLVideoElement, 'v')
    expect(setPoster).not.toHaveBeenCalled()
    sendFrame(video, 'v')
    sendFrame(video, 'v')
    expect(setPoster).toHaveBeenCalledExactlyOnceWith('v', jpeg)
  })
})

describe('an album', () => {
  it('asks for photos as wide as their cells', () => {
    const cells = (n: number): number[] => Array.from({ length: n }, (_, i) => albumCell(n, i))
    expect(cells(2)).toEqual([210, 210])
    expect(cells(3)).toEqual([280, 140, 140])
    expect(cells(5)).toEqual([210, 210, 140, 140, 140])
    expect(cells(6)).toEqual([140, 140, 140, 140, 140, 140])
  })

  it('keeps the place of a photo that is not here', () => {
    const photo = { kind: 'image' as const, mime: 'image/jpeg' }
    const html = renderToStaticMarkup(
      createElement(AttachmentList, {
        message: message([attachment(photo), away(photo), attachment(photo)]),
        open: false,
      }),
    )
    expect(html).toContain('album-grid n3')
    const cells = html.split('class="cell"').slice(1)
    expect(cells.map((cell) => cell.includes('tile-coming'))).toEqual([false, true, false])
  })

  it('shares its class with no other grid, which once stacked the photos', () => {
    const css = (name: string): string =>
      readFileSync(new URL(`../../styles/${name}.css`, import.meta.url), 'utf8')
    expect(css('thread')).toContain('.album-grid {')
    expect(css('thread')).not.toContain('.media-grid')
    expect(css('panels')).not.toContain('.album-grid')
  })
})
