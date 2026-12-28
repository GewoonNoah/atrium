/**
 * Whose emoji Atrium shows. The pictures come from a font that is on this device: Atrium does not
 * bring one, as not every maker allows that. `family` is a @font-face in styles/customize.css.
 */
export const EMOJI_STYLES = [
  { id: 'apple', label: 'Apple', family: 'Emoji Apple' },
  { id: 'google', label: 'Google', family: 'Emoji Google' },
  { id: 'microsoft', label: 'Microsoft', family: 'Emoji Microsoft' },
  { id: 'twemoji', label: 'Twemoji', family: 'Emoji Twemoji' },
] as const

export type EmojiStyle = (typeof EMOJI_STYLES)[number]
/** "system" leaves it to the device, also when the font of a style is not on it. */
export type EmojiChoice = 'system' | EmojiStyle['id']

export const EMOJI_CHOICES: readonly EmojiChoice[] = ['system', ...EMOJI_STYLES.map((s) => s.id)]

/** The styles with a font on this device. */
export async function installedEmojiStyles(
  faces: Iterable<FontFace> = document.fonts,
): Promise<EmojiStyle[]> {
  // Some browsers give the name with its quotes.
  const byFamily = new Map([...faces].map((f) => [f.family.replace(/["']/g, ''), f]))
  const found = await Promise.all(
    EMOJI_STYLES.map(async ({ family }) => {
      const face = byFamily.get(family)
      return face
        ? face.load().then(
            () => true,
            () => false,
          )
        : false
    }),
  )
  return EMOJI_STYLES.filter((_, i) => found[i])
}
