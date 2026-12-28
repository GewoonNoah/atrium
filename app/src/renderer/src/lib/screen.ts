/** Below this width the window shows one thing at a time: the chats, or one chat, or a page. */
export const PHONE_WIDTH = 720
export const PHONE_QUERY = `(max-width: ${PHONE_WIDTH}px)`

const matches = (query: string): boolean =>
  typeof window !== 'undefined' && !!window.matchMedia?.(query).matches

export const isPhone = (): boolean => matches(PHONE_QUERY)

/** Fingers and an on-screen keyboard, whatever the size of the screen. */
export const isTouch = (): boolean => matches('(pointer: coarse)')
