/**
 * The place of a notification about one message or reaction of a chat. What has the same tag takes the
 * place of the one before it. core/internal/push and sw.js make them the same way.
 */
export const noticeTag = (chatId: string, about: string): string => `${chatId}#${about}`

/** Whether a notification is this one, or one about something in the chat with this tag. */
export const isUnder = (tag: string, of: string): boolean => tag === of || tag.startsWith(`${of}#`)
