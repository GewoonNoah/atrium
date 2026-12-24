interface Picture {
  src: string
  complete: boolean
  naturalWidth: number
}

/**
 * The address under which a picture of this file is on the page now, such as the tile that was
 * clicked. Exactly that one is in the cache; another width would be a new thumbnail to make.
 */
export function shownPicture(images: Iterable<Picture>, url: string): string | undefined {
  let best: Picture | undefined
  for (const img of images) {
    const path = img.src.split(/[?#]/)[0]!
    if (!url || !path.endsWith(url) || !img.complete) continue
    if (img.naturalWidth > (best?.naturalWidth ?? 0)) best = img
  }
  return best?.src
}
