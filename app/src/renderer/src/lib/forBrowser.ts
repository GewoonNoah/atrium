import type { Gif } from '@shared/ipc'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { ownAddress } from './aiProvider'
import { previewOf } from './gifs'
import { downloadGif, gifPreview, hasAi, hasSecret, searchGifs, type Can } from './helper'
import { readNames } from './voiceNames'
import { hereReady, samplesOfWav, textOfSaid, warmSpeech } from './voiceText'

/** A page from before the previews came one by one wants them all at once. */
async function gifsFor(query: string, later: boolean): Promise<Gif[]> {
  const gifs = await searchGifs(query)
  if (later) return gifs
  await Promise.allSettled(gifs.map((gif) => previewOf(gif)))
  return gifs.filter((gif) => gif.preview)
}

/**
 * The other side of lib/helper.ts: what a browser asks of this window. Only in the desktop app. `id`
 * is that of the question, to get the file that came with it.
 */
export async function doForBrowser(
  call: string,
  data: Record<string, unknown>,
  id: string,
): Promise<unknown> {
  if (!window.atrium) throw new Error('This only works in the desktop app')
  switch (call) {
    case 'can': {
      const { aiUrl } = useStore.getState().prefs
      const [ai, key, giphy] = await Promise.all([
        hasAi().catch(() => false),
        hasSecret('ai'),
        hasSecret('giphy'),
      ])
      return {
        ai,
        giphy,
        speech: key || hereReady(),
        hear: key || hereReady(),
        ai_url: ownAddress() ?? aiUrl,
      } satisfies Can
    }
    case 'ai': {
      const { askAi } = await import('./ai')
      const { instruction, text, soon } = data
      return { text: await askAi(String(instruction ?? ''), String(text ?? ''), soon === true) }
    }
    case 'transcribe': {
      const { textOf } = await import('./voiceText')
      const media = encodeURIComponent(String(data.media_id ?? ''))
      return { text: await textOf(getClient().mediaUrl(`/v1/media/${media}`)) }
    }
    case 'hear': {
      void readNames()
      // Somebody is about to talk.
      if (data.sound !== true) {
        warmSpeech()
        return { text: '' }
      }
      const file = await (await getClient().agentAppFile(id)).arrayBuffer()
      return { text: await textOfSaid(samplesOfWav(file), data.language === 'nl' ? 'nl' : 'en') }
    }
    case 'gifs':
      return gifsFor(String(data.query ?? '').slice(0, 200), data.later === true)
    case 'gif-preview':
      return { preview: await gifPreview(String(data.from ?? '')) }
    case 'gif': {
      const { base64 } = await import('@shared/office/zip')
      const gif = await downloadGif(String(data.id ?? ''), data.video === true)
      return { data: base64(new Uint8Array(await gif.arrayBuffer())) }
    }
  }
  throw new Error('This version of Atrium cannot do that')
}
