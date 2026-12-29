import { app, Menu, Tray, type NativeImage } from 'electron'
import { loadImage } from './assets'
import { mt, onLanguage } from './lang'

const isMac = process.platform === 'darwin'

/** The notification-area icon: click opens Atrium, the menu can open or quit. */
export class TrayIcon {
  private tray: Tray | null = null
  private own: NativeImage | null = null

  constructor(private readonly open: () => void) {
    onLanguage(() => this.setMenu())
  }

  get visible(): boolean {
    return this.tray !== null
  }

  show(): void {
    if (this.tray) return
    const tray = new Tray(this.image())
    tray.setToolTip('Atrium')
    // On macOS a click opens the menu, which is what people expect there.
    if (!isMac) tray.on('click', this.open)
    this.tray = tray
    this.setMenu()
  }

  /** In other colours, or null for the normal one. macOS gives everything in its menu bar one colour. */
  setImage(own: NativeImage | null): void {
    this.own = own
    this.tray?.setImage(this.image())
  }

  private image(): NativeImage {
    if (!isMac) return this.own ?? loadImage('tray.png')
    const image = loadImage('trayTemplate.png')
    image.setTemplateImage(true)
    return image
  }

  private setMenu(): void {
    this.tray?.setContextMenu(
      Menu.buildFromTemplate([
        { label: mt('Open Atrium'), click: this.open },
        { type: 'separator' },
        { label: mt('Quit Atrium'), click: () => app.quit() },
      ]),
    )
  }

  hide(): void {
    this.tray?.destroy()
    this.tray = null
  }
}
