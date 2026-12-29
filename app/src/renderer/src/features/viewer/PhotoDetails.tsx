import type { Attachment } from '@/api/types'
import { displayName } from '@/lib/files'
import { formatBuild, formatFileSize } from '@/lib/time'
import { DetailsPanel } from './DetailsPanel'
import { MoreFacts } from './MoreFacts'
import { Fact, plain, whole } from './Fact'
import { readHead, readPhoto, shutter, type CameraData, type PhotoFile } from './photoFile'

const read = async (
  url: string,
  signal: AbortSignal,
): Promise<{ size: number; file: PhotoFile | null }> => {
  const { head, size } = await readHead(url, signal)
  return { size, file: readPhoto(head) }
}

/** The technical details of a photo, beside it. What the file says itself comes from its start. */
export function PhotoDetails({ attachment }: { attachment: Attachment }) {
  return (
    <DetailsPanel
      attachment={attachment}
      read={read}
      usual={(file, size) => <PhotoFacts attachment={attachment} size={size} file={file} />}
      more={(file, size) => <MoreFacts attachment={attachment} size={size} file={file} />}
    />
  )
}

export function PhotoFacts({
  attachment: a,
  size = a.size,
  file,
}: {
  attachment: Attachment
  size?: number
  file: PhotoFile | null
}) {
  const width = file?.width || a.width
  const height = file?.height || a.height
  const pixels = width && height ? (width * height) / 1_000_000 : 0
  const type = file?.format ?? /^image\/([a-z]+)/.exec(a.mime)?.[1]?.toUpperCase()
  return (
    <>
      <h3>Photo</h3>
      <dl>
        <Fact label="Name">{displayName(a.name)}</Fact>
        <Fact label="Type">{type}</Fact>
        <Fact label="Size" title={size ? `${whole.format(size)} bytes` : undefined}>
          {size ? formatFileSize(size) : null}
        </Fact>
        <Fact label="Dimensions">{width && height ? `${width} × ${height}` : null}</Fact>
        <Fact label="Resolution">{pixels >= 0.1 ? `${plain(pixels)} megapixels` : null}</Fact>
        <Fact
          label="Quality"
          title="Worked out from how strongly the photo was compressed when it was last saved"
        >
          {file?.lossless ? 'Lossless' : file?.quality ? `About ${file.quality} out of 100` : null}
        </Fact>
        <Fact label="Color depth">{file?.bits ? `${file.bits} bits per color` : null}</Fact>
      </dl>
      {file?.camera && <CameraFacts camera={file.camera} />}
      {file?.complete && !file.camera && !file.extra && (
        <p>This photo has no camera data. Many networks take it out when a photo is sent.</p>
      )}
    </>
  )
}

function CameraFacts({ camera: c }: { camera: CameraData }) {
  const exposure = [
    c.exposure && `${shutter(c.exposure, plain)} s`,
    c.aperture && `f/${plain(c.aperture)}`,
    c.iso && `ISO ${c.iso}`,
  ].filter(Boolean)
  return (
    <>
      <h3>Camera</h3>
      <dl>
        <Fact label="Taken">{c.takenAt ? formatBuild(c.takenAt) : null}</Fact>
        <Fact label="Device">{c.device && displayName(c.device)}</Fact>
        <Fact label="Lens">{c.lens && displayName(c.lens)}</Fact>
        <Fact label="Exposure">{exposure.join(' · ')}</Fact>
        <Fact label="Focal length">{c.focal ? `${plain(c.focal)} mm` : null}</Fact>
        <Fact label="Software">{c.software && displayName(c.software)}</Fact>
        <Fact label="Location">
          {c.place && `${c.place.lat.toFixed(5)}, ${c.place.lng.toFixed(5)}`}
        </Fact>
      </dl>
    </>
  )
}
