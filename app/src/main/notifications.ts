import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nativeImage, Notification } from 'electron'
import type { NotifyPayload } from '../shared/ipc'
import { isUnder } from '../shared/noticeTag'
import { truncate } from './util/text'

const MAX_ICON = 1_000_000
const MAX_PHOTO = 3_000_000
const PNG = 'data:image/png;base64,'
const JPEG = 'data:image/jpeg;base64,'
/** How many stay clickable. Without a reference here a click does nothing once memory is cleaned. */
const KEPT = 100
/**
 * The notifications of Omarchy stay on the screen for their few seconds after they were closed, but
 * a click on them then no longer reaches Atrium. So there they are left to go by themselves.
 */
const leavesByItself = (): boolean => process.platform === 'linux' && !!process.env.OMARCHY_PATH

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max

export function parseNotification(raw: unknown): NotifyPayload | null {
  const p = raw as Record<keyof NotifyPayload, unknown> | null
  if (!p || !isText(p.title, 2000) || !isText(p.body, 5000) || !isText(p.chatId, 500)) return null
  return {
    title: truncate(p.title, 120),
    body: truncate(p.body, 600),
    chatId: p.chatId,
    tag: isText(p.tag, 500) && p.tag ? p.tag : p.chatId,
    icon: isText(p.icon, MAX_ICON) && p.icon.startsWith(PNG) ? p.icon : undefined,
    photo: isText(p.photo, MAX_PHOTO) && p.photo.startsWith(JPEG) ? p.photo : undefined,
  }
}

function drop(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch {
    // Windows still reads it. The next start of Atrium takes it away.
  }
}

const SIGNS: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
/** Text for in XML. One sign that may not be in there would keep the whole notification away. */
const xml = (text: string): string =>
  text
    .replace(/[\ud800-\udfff]/gu, '\ufffd') // half an emoji
    // eslint-disable-next-line no-control-regex
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replace(/[&<>"]/g, (sign) => SIGNS[sign] ?? '')

/** A notification of Windows with a large photo. Electron has no option for that. */
export function toast(p: NotifyPayload, photo: string, icon: string | undefined): string {
  const face = icon
    ? `<image placement="appLogoOverride" hint-crop="none" src="${xml(icon)}"/>`
    : ''
  return (
    '<toast><visual><binding template="ToastGeneric">' +
    `<text>${xml(p.title)}</text><text>${xml(p.body)}</text>${face}` +
    `<image placement="hero" src="${xml(photo)}"/>` +
    '</binding></visual><audio silent="true"/></toast>'
  )
}

/** The notifications of the computer: at most one for each tag. */
export class Notifications {
  private readonly shown = new Map<string, Notification>()
  /** Those that a newer one came for, or whose chat was read, and that can still be on the screen. */
  private readonly leaving = new Set<Notification>()
  private count = 0
  private files = 0

  /** `folder` is for the photos that Windows shows: it only takes files. Nothing else goes there. */
  constructor(private readonly folder: string) {
    this.empty()
  }

  show(p: NotifyPayload, onClick: () => void): void {
    const tag = p.tag || `other:${(this.count += 1)}`
    // Windows and macOS put it in the place of the one with this id. Windows takes 64 characters.
    const id = this.idOf(tag)
    if (process.platform === 'linux') this.close(tag)
    const pictures = process.platform === 'win32' ? this.save(id, p) : undefined
    // A Mac shows one picture, which grows when the notification is opened.
    const picture = (process.platform === 'darwin' && p.photo) || p.icon
    const notification = new Notification({
      id,
      title: p.title,
      body: p.body,
      icon: picture ? nativeImage.createFromDataURL(picture) : undefined,
      // The renderer plays its own sound.
      silent: true,
      ...(pictures && { toastXml: toast(p, pictures.photo, pictures.icon) }),
    })
    if (pictures)
      notification.on('failed', () => {
        if (this.shown.get(tag) === notification)
          this.show({ ...p, tag, photo: undefined }, onClick)
      })
    notification.on('click', () => {
      if (this.shown.get(tag) === notification) {
        this.shown.delete(tag)
        this.remove(id)
      }
      onClick()
    })
    this.shown.delete(tag)
    this.shown.set(tag, notification)
    const [oldest] = this.shown.keys()
    if (this.shown.size > KEPT && oldest !== undefined) {
      this.shown.delete(oldest)
      this.remove(this.idOf(oldest))
    }
    notification.show()
  }

  /** Takes away the one with this tag, and for a chat also those of its messages. */
  clear(of: string): void {
    for (const tag of [...this.shown.keys()].filter((t) => isUnder(t, of))) {
      this.close(tag)
      this.shown.delete(tag)
      this.remove(this.idOf(tag))
    }
  }

  /** Takes away the photos of the last time, or of now when Atrium stops. */
  empty(): void {
    drop(this.folder)
  }

  private close(tag: string): void {
    const notification = this.shown.get(tag)
    if (!notification) return
    if (!leavesByItself()) return notification.close()
    this.leaving.add(notification)
    const [oldest] = this.leaving
    if (this.leaving.size > KEPT && oldest) this.leaving.delete(oldest)
  }

  private idOf(tag: string): string {
    return createHash('sha256').update(tag).digest('hex').slice(0, 32)
  }

  private remove(id: string): void {
    drop(join(this.folder, id))
  }

  /** Puts the pictures of a notification in files, in the place of those of the one before it. */
  private save(id: string, p: NotifyPayload): { photo: string; icon?: string } | undefined {
    try {
      this.remove(id)
      if (!p.photo) return undefined
      const folder = join(this.folder, id)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const write = (name: string, data: string): string => {
        // Windows remembers a picture by its name.
        const file = join(folder, `${(this.files += 1)}-${name}`)
        writeFileSync(file, Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'))
        return pathToFileURL(file).href
      }
      return { photo: write('photo.jpg', p.photo), icon: p.icon && write('icon.png', p.icon) }
    } catch {
      return undefined // the notification goes without
    }
  }
}
