import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { assetPath } from './assets'
import { dressedEntry, entryPlaces, menuEntry, systemEntries, writesEntry } from './util/linux'

const text = (path: string): Promise<string | null> => readFile(path, 'utf8').catch(() => null)

/** At once, because a desktop reads the entry as soon as it changes. */
async function writeEntry(entry: string, content: string): Promise<void> {
  await mkdir(dirname(entry), { recursive: true })
  await writeFile(`${entry}.new`, content)
  await rename(`${entry}.new`, entry)
  listFiles(entry)
}

/** Desktops find the files that Atrium opens in a list that this makes. Not every system has it. */
function listFiles(entry: string): void {
  execFile('update-desktop-database', [dirname(entry)], () => undefined)
}

/**
 * Puts an AppImage in the menu of the desktop. Without an entry a launcher does not know Atrium,
 * the window has no icon under Wayland, and it cannot be the program for mail addresses. `own` is
 * the file with the icon that somebody chose.
 */
export async function addToMenu(own: string | null): Promise<void> {
  const image = process.env.APPIMAGE
  if (process.platform !== 'linux' || !app.isPackaged || !image) return
  const { entry, icon } = entryPlaces(process.env, homedir())
  const made = join(app.getPath('userData'), 'menu-entry')
  const wanted = menuEntry(image, own ?? icon)
  const current = await text(entry)
  const installed = systemEntries(process.env, homedir()).some((path) => existsSync(path))
  if (!writesEntry({ current, wanted, installed, madeBefore: existsSync(made) })) return
  await mkdir(dirname(icon), { recursive: true })
  await copyFile(assetPath('icon.png'), icon)
  await writeEntry(entry, wanted)
  await writeFile(made, '')
}

/** Gives Atrium the icon that somebody chose in the menu and the dock, or its own one for null. */
export async function dressMenu(own: string | null): Promise<void> {
  const { entry, icon } = entryPlaces(process.env, homedir())
  // For an entry that somebody made, which finds the icon by the name of Atrium.
  const wanted = own ?? (process.env.APPIMAGE ? assetPath('icon.png') : null)
  const [before, after] = await Promise.all(
    [icon, wanted].map((path) => (path ? readFile(path).catch(() => null) : null)),
  )
  if (after ? !before?.equals(after) : before) {
    await mkdir(dirname(icon), { recursive: true })
    if (after) await writeFile(icon, after)
    else await rm(icon, { force: true })
    // Desktops only look for new icons when the folder of the theme has another time.
    const now = new Date()
    await utimes(join(dirname(icon), '../..'), now, now)
  }

  let system: string | null = null
  for (const path of systemEntries(process.env, homedir())) system ??= await text(path)
  const current = await text(entry)
  const next = dressedEntry({ current, system, own, original: icon })
  if (next === current) return
  if (next !== null) return writeEntry(entry, next)
  await rm(entry, { force: true })
  listFiles(entry)
}
