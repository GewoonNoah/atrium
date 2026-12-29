import { stripBidi } from '@shared/bidi'

export interface ZipFile {
  name: string
  data: Uint8Array<ArrayBuffer>
}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let i = 0; i < 8; i += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  return c
})

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of data) c = TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Safe on every system: no folders, no signs that Windows refuses, nothing that turns a name around. */
function safeName(name: string): string {
  const clean = stripBidi(name)
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
  if (clean.length <= 120) return clean || 'file'
  const ending = /\.[^. ]{1,10}$/.exec(clean)?.[0] ?? ''
  return `${Array.from(clean).slice(0, 100).join('').trimEnd()}${ending}`
}

/** Names that can be in one folder: a second "photo.jpg" is "photo (2).jpg". */
export function namesInZip(names: string[]): string[] {
  const taken = new Set<string>()
  return names.map((given) => {
    const name = safeName(given)
    const dot = name.lastIndexOf('.')
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
    let own = name
    for (let n = 2; taken.has(own.toLowerCase()); n += 1) own = `${stem} (${n})${ending}`
    taken.add(own.toLowerCase())
    return own
  })
}

/** The files as they are, in one zip. Most files in a mail are packed already. */
export function zipOf(files: ZipFile[], at = new Date()): Blob {
  const names = namesInZip(files.map((f) => f.name))
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1)
  const day = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
  const body: Uint8Array<ArrayBuffer>[] = []
  const list: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  let listSize = 0
  files.forEach(({ data }, i) => {
    const name = new TextEncoder().encode(names[i])
    const about = new DataView(new ArrayBuffer(26))
    about.setUint16(0, 20, true) // the version that is needed
    about.setUint16(2, 0x0800, true) // names are UTF-8
    about.setUint16(6, time, true)
    about.setUint16(8, day, true)
    about.setUint32(10, crc32(data), true)
    about.setUint32(14, data.length, true)
    about.setUint32(18, data.length, true)
    about.setUint16(22, name.length, true)

    const head = new Uint8Array(30 + name.length)
    new DataView(head.buffer).setUint32(0, 0x04034b50, true)
    head.set(new Uint8Array(about.buffer), 4)
    head.set(name, 30)
    body.push(head, data)

    const entry = new Uint8Array(46 + name.length)
    const view = new DataView(entry.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint16(4, 20, true)
    entry.set(new Uint8Array(about.buffer), 6)
    view.setUint32(42, offset, true)
    entry.set(name, 46)
    list.push(entry)

    offset += head.length + data.length
    listSize += entry.length
  })
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, listSize, true)
  end.setUint32(16, offset, true)
  return new Blob([...body, ...list, end.buffer], { type: 'application/zip' })
}
