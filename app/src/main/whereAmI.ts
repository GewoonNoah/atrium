import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dialog, type BrowserWindow } from 'electron'
import type { WhereAmI } from '../shared/ipc'
import { httpRequest } from './http'
import { mt } from './lang'
import { placeIn, wifiPoints } from './util/wifi'

/** Made by volunteers, and what other Linux programs use for this. It needs no key. */
const SERVICE = 'https://api.beacondb.net/v1/geolocate'
/** A place needs more than one network: a single one can have moved with its owner. */
const FEWEST = 2
/** From the yes of a person until the page has asked the system. */
const ALLOWED_MS = 60_000

const run = promisify(execFile)

/**
 * Where this computer is, each time only after a person says yes. Windows and macOS know it
 * themselves, and the page asks them. Linux often has nothing for it, and Chromium would need a key
 * of Google there, so Atrium looks up the Wi-Fi networks around it.
 */
export class Whereabouts {
  private allowedUntil = 0

  /** Whether the page may ask the system now. */
  readonly allowed = (): boolean => Date.now() < this.allowedUntil

  async find(owner: BrowserWindow | null): Promise<WhereAmI> {
    const linux = process.platform === 'linux'
    const options = {
      type: 'question' as const,
      title: mt('Use my location'),
      message: mt('May Atrium look up where you are?'),
      detail: linux
        ? mt(
            'Atrium sends the addresses and strength of the Wi-Fi networks around you to beaconDB, which answers with a place. You see it before you send it to anyone.',
          )
        : mt('Atrium asks your computer for it. You see the place before you send it to anyone.'),
      buttons: [mt('Cancel'), mt('Allow')],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    }
    const { response } = owner
      ? await dialog.showMessageBox(owner, options)
      : await dialog.showMessageBox(options)
    if (response !== 1) return 'no'
    if (linux) return byWifi()
    this.allowedUntil = Date.now() + ALLOWED_MS
    return 'ask-system'
  }
}

async function byWifi(): Promise<WhereAmI> {
  const list = await run(
    'nmcli',
    ['-t', '-e', 'yes', '-f', 'BSSID,SIGNAL,SSID', 'device', 'wifi', 'list'],
    { timeout: 20_000 },
  ).catch(() => null)
  const wifiAccessPoints = wifiPoints(list?.stdout ?? '')
  if (wifiAccessPoints.length < FEWEST) return 'no-wifi'
  const answer = await httpRequest({
    url: SERVICE,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'Atrium' },
    // Without a guess from the internet address: that is often another city.
    body: Buffer.from(
      JSON.stringify({
        considerIp: false,
        fallbacks: { ipf: false, lacf: false },
        wifiAccessPoints,
      }),
    ),
    timeoutMs: 15_000,
    maxBytes: 64 * 1024,
  }).catch(() => null)
  return (answer?.status === 200 && placeIn(answer.body.toString('utf8'))) || 'unknown'
}
