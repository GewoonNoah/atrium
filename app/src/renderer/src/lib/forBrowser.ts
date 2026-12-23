import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { isLocalService } from './ask'
import type { Can } from './helper'
import { hereReady } from './voiceText'

/** The other side of lib/helper.ts: what a browser asks of this window. Only in the desktop app. */
export async function doForBrowser(call: string, data: Record<string, unknown>): Promise<unknown> {
  const bridge = window.atrium
  if (!bridge) throw new Error('This only works in the desktop app')
  switch (call) {
    case 'can': {
      const { aiUrl } = useStore.getState().prefs
      const [key, giphy] = await Promise.all([bridge.hasSecret('ai'), bridge.hasSecret('giphy')])
      return {
        ai: key || isLocalService(aiUrl),
        giphy,
        speech: key || hereReady(),
        ai_url: aiUrl,
      } satisfies Can
    }
    case 'ai': {
      const { askAi } = await import('./ai')
      return { text: await askAi(String(data.instruction ?? ''), String(data.text ?? '')) }
    }
    case 'transcribe': {
      const { textOf } = await import('./voiceText')
      const media = encodeURIComponent(String(data.media_id ?? ''))
      return { text: await textOf(getClient().mediaUrl(`/v1/media/${media}`)) }
    }
    case 'gifs':
      return bridge.searchGifs(String(data.query ?? '').slice(0, 200))
    case 'gif': {
      const { base64 } = await import('@shared/office/zip')
      return { data: base64(new Uint8Array(await bridge.downloadGif(String(data.id ?? '')))) }
    }
  }
  throw new Error('This version of Atrium cannot do that')
}
