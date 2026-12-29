/** A Wi-Fi network that this computer sees, as a location service wants to have it. */
export interface WifiPoint {
  macAddress: string
  /** In dBm. */
  signalStrength: number
}

/** More does not make the place better. */
const MOST = 30

/** What `nmcli -t -f BSSID,SIGNAL,SSID device wifi list` says: "AA\:BB\:...:71:Name of it". */
export function wifiPoints(list: string): WifiPoint[] {
  const found: WifiPoint[] = []
  for (const line of list.split('\n')) {
    const match = /^((?:[0-9A-F]{2}\\:){5}[0-9A-F]{2}):(\d{1,3}):(.*)$/i.exec(line)
    if (!match) continue
    const macAddress = (match[1] ?? '').replaceAll('\\', '').toLowerCase()
    // An owner who does not want to be used for this says so in the name.
    if ((match[3] ?? '').endsWith('_nomap')) continue
    // An address that a device made up, such as the hotspot of a phone, is nowhere in particular.
    if (parseInt(macAddress.slice(0, 2), 16) & 2) continue
    // NetworkManager gives the strength as a percentage.
    found.push({ macAddress, signalStrength: Math.round(Number(match[2]) / 2 - 100) })
  }
  return found.sort((a, b) => b.signalStrength - a.signalStrength).slice(0, MOST)
}

export interface Found {
  lat: number
  lng: number
  /** In meters. */
  accuracy: number
}

/** An estimate that is this rough would send people to the wrong part of town. */
const ROUGHEST_M = 2000

/** The place in the answer of the location service, or null when it does not really know. */
export function placeIn(body: string): Found | null {
  try {
    const answer = JSON.parse(body) as {
      location?: { lat?: unknown; lng?: unknown }
      accuracy?: unknown
      fallback?: unknown
    }
    const { lat, lng } = answer.location ?? {}
    const { accuracy } = answer
    if (typeof lat !== 'number' || typeof lng !== 'number' || typeof accuracy !== 'number')
      return null
    // With a fallback it is only where the internet connection seems to come from.
    if (answer.fallback || accuracy > ROUGHEST_M) return null
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
    return { lat, lng, accuracy }
  } catch {
    return null
  }
}
