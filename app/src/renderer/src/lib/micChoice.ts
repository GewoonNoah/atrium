/** Which microphone Atrium listens to. It is about what is connected here, so it does not sync. */
const KEY = 'atrium.microphone'

export interface Microphone {
  id: string
  name: string
}

/** Empty for the one that the system uses. */
export function chosenMic(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

export function chooseMic(id: string): void {
  try {
    if (id) localStorage.setItem(KEY, id)
    else localStorage.removeItem(KEY)
  } catch {
    // Storage may be unavailable; it then stays the one of the system.
  }
}

/**
 * Opens the chosen microphone, or the one of the system when that is not connected now. It asks for
 * exactly that one: Chromium gives the one of the system to who only prefers another. With `video`
 * the camera opens too, so a browser asks one question for both.
 */
export async function openMic(
  audio: MediaTrackConstraints,
  video?: MediaTrackConstraints,
): Promise<MediaStream> {
  const id = chosenMic()
  if (id) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...audio, deviceId: { exact: id } },
        ...(video && { video }),
      })
    } catch (error) {
      // An OverconstrainedError is a DOMException in some browsers only.
      const { name } = error as { name?: string }
      if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw error
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio, ...(video && { video }) })
}

/** The microphones that are connected. A browser only names them once the microphone was allowed. */
export async function microphones(): Promise<Microphone[]> {
  const devices = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? []
  return devices
    .filter((d) => d.kind === 'audioinput' && d.label)
    .filter((d) => !['', 'default', 'communications'].includes(d.deviceId))
    .map((d) => ({ id: d.deviceId, name: d.label }))
}
