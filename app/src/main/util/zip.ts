import { inflateRawSync } from 'node:zlib'
import { openZip, type Zip } from '../../shared/office/zip'

export const readZip = (data: Uint8Array): Zip =>
  openZip(data, (packed, limit) => inflateRawSync(packed, { maxOutputLength: limit }))
