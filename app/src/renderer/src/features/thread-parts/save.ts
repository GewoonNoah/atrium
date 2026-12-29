import { td } from '@/lib/i18n'
import { getClient } from '@/api/session'
import type { Attachment } from '@/api/types'
import { useStore } from '@/store'

/**
 * Saves media through the desktop bridge, or as browser downloads when there is none. Answers false
 * when it did not work, which it has then said.
 */
export async function saveAttachments(list: Pick<Attachment, 'url' | 'name'>[]): Promise<boolean> {
  const { showToast } = useStore.getState()
  // The desktop side only saves absolute media addresses of the core, not relative ones.
  const files = list.map((a) => ({ url: srcOf(a), name: a.name || 'file' }))
  const bridge = window.atrium
  if (bridge?.saveMedia && !files.some((f) => f.url.startsWith('blob:'))) {
    try {
      const saved = await bridge.saveMedia(files)
      if (saved !== null)
        showToast(saved === 1 ? 'Saved' : `Saved ${saved} files`, { tone: 'done' })
      return true
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
          : ''
      showToast(td(reason) || 'Could not save the file', { tone: 'error' })
      return false
    }
  }
  for (const file of files) {
    try {
      // First the bytes: a browser does not send a download through the service worker.
      const res = await fetch(file.url)
      if (!res.ok) throw new Error(res.statusText)
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch {
      showToast('Could not save the file', { tone: 'error' })
      return false
    }
  }
  return true
}

/** A picture that can go on the clipboard. */
export const isPicture = (a: Pick<Attachment, 'kind' | 'mime'>): boolean =>
  a.kind === 'image' || (a.kind === 'sticker' && a.mime.startsWith('image/'))

/** The clipboard only takes PNG, so any other kind of picture is drawn again. */
async function pngOf(url: string): Promise<Blob> {
  // The picture may be cached from an <img>, without the header that lets a script read it.
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const blob = await response.blob()
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
  bitmap.close()
  return canvas.convertToBlob({ type: 'image/png' })
}

/** Puts a picture on the clipboard in full size, to paste in another chat or app. */
export async function copyPicture(a: Pick<Attachment, 'url'>): Promise<void> {
  const { showToast } = useStore.getState()
  try {
    // Given as a promise, so the copy still counts as part of the click when the picture is large.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngOf(srcOf(a)) })])
    showToast('Copied', { tone: 'done' })
  } catch {
    showToast('Could not copy', { tone: 'error' })
  }
}

/** The address of a file; with a width (in CSS pixels) the core sends a thumbnail. */
export const srcOf = (a: Pick<Attachment, 'url'>, width?: number): string =>
  a.url.startsWith('blob:') ? a.url : getClient().mediaUrl(a.url, width)
