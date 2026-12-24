/** The pieces of a call on their way to and from the core. core/internal/calls/frame.go has the other side. */
export const AUDIO = 1
export const VIDEO = 2
export const SIGNAL = 3

export interface Frame {
  kind: number
  /** A picture that can be shown without the ones before it. */
  key?: boolean
  /** How long a picture stays, in ms; for a signal its number. */
  stamp: number
  data: Uint8Array<ArrayBuffer>
}

const HEAD = 10

export function packFrames(frames: Frame[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(frames.reduce((n, f) => n + HEAD + f.data.length, 0))
  const view = new DataView(out.buffer)
  let at = 0
  for (const f of frames) {
    out[at] = f.kind
    out[at + 1] = f.key ? 1 : 0
    view.setUint32(at + 2, f.data.length)
    view.setUint32(at + 6, f.stamp)
    out.set(f.data, at + HEAD)
    at += HEAD + f.data.length
  }
  return out
}

export function readFrames(buffer: ArrayBuffer): Frame[] {
  const view = new DataView(buffer)
  const out: Frame[] = []
  let at = 0
  while (at < buffer.byteLength) {
    if (at + HEAD > buffer.byteLength) throw new Error('These are not frames of a call')
    const size = view.getUint32(at + 2)
    if (at + HEAD + size > buffer.byteLength) throw new Error('These are not frames of a call')
    out.push({
      kind: view.getUint8(at),
      key: (view.getUint8(at + 1) & 1) === 1,
      stamp: view.getUint32(at + 6),
      data: new Uint8Array(buffer, at + HEAD, size),
    })
    at += HEAD + size
  }
  return out
}
