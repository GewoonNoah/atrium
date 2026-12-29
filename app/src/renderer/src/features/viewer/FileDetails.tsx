import type { Attachment } from '@/api/types'
import { displayName } from '@/lib/files'
import { formatBuild, formatFileSize } from '@/lib/time'
import { DetailsPanel } from './DetailsPanel'
import { Checksum, Fact, plain, whole } from './Fact'
import { stageOf } from './kind'
import { readMedia, type MediaFile } from './mediaFile'
import { ratioOf } from './ratio'

/** The technical details of a video, sound, document or any other file, beside it. */
export function FileDetails({ attachment }: { attachment: Attachment }) {
  return (
    <DetailsPanel
      attachment={attachment}
      read={readMedia}
      usual={(file, size) => <FileFacts attachment={attachment} size={size} file={file} />}
      more={(file, size) => <MoreFileFacts attachment={attachment} size={size} file={file} />}
    />
  )
}

interface Props {
  attachment: Attachment
  size?: number
  file: MediaFile | null
}

/** "0:07", "12:30" or "1:02:03". */
export function lengthOf(seconds: number): string {
  const all = Math.max(1, Math.round(seconds))
  const [h, m, s] = [Math.floor(all / 3600), Math.floor(all / 60) % 60, all % 60]
  const two = (n: number): string => String(n).padStart(2, '0')
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`
}

const secondsOf = (a: Attachment, file: MediaFile | null): number =>
  file?.length ?? (a.duration_ms ?? 0) / 1000

const sizeOf = (a: Attachment, file: MediaFile | null): { width?: number; height?: number } =>
  file?.video?.width && file.video.height ? file.video : a

export function FileFacts({ attachment: a, size, file }: Props) {
  const stage = stageOf(a)
  const video = a.kind === 'video' || stage === 'video'
  const sound = a.kind === 'audio' || stage === 'audio'
  const extension = /\.([a-z0-9]{1,5})$/i.exec(a.name)?.[1]?.toUpperCase()
  const seconds = secondsOf(a, file)
  const { width, height } = sizeOf(a, file)
  const some = file?.takenAt || file?.device || file?.software || file?.place
  return (
    <>
      <h3>{video ? 'Video' : sound ? 'Sound' : 'File'}</h3>
      <dl>
        <Fact label="Name">{displayName(a.name)}</Fact>
        <Fact label="Type">{file?.format ?? extension}</Fact>
        <Fact label="Size" title={size ? `${whole.format(size)} bytes` : undefined}>
          {size ? formatFileSize(size) : null}
        </Fact>
        <Fact label="Duration">{seconds ? lengthOf(seconds) : null}</Fact>
        <Fact label="Pages">{a.pages}</Fact>
        <Fact label="Dimensions">{width && height ? `${width} × ${height}` : null}</Fact>
        <Fact label="Frame rate">
          {file?.video?.fps ? `${plain(file.video.fps)} per second` : null}
        </Fact>
      </dl>
      {file && some && (
        <>
          <h3>Recording</h3>
          <dl>
            <Fact label="Taken">{file.takenAt ? formatBuild(file.takenAt) : null}</Fact>
            <Fact label="Device">{file.device && displayName(file.device)}</Fact>
            <Fact label="Software">{file.software && displayName(file.software)}</Fact>
            <Fact label="Location">
              {file.place && `${file.place.lat.toFixed(5)}, ${file.place.lng.toFixed(5)}`}
            </Fact>
          </dl>
        </>
      )}
    </>
  )
}

/** Bits in a second, for the whole file. */
const speedOf = (bits: number): string =>
  bits >= 1_000_000 ? `${plain(bits / 1_000_000)} Mbps` : `${Math.round(bits / 1000)} kbps`

export function MoreFileFacts({ attachment: a, size, file }: Props) {
  const seconds = secondsOf(a, file)
  const { width, height } = sizeOf(a, file)
  const channels = file?.sound?.channels
  return (
    <dl>
      <Fact label="File type">{a.mime}</Fact>
      <Fact label="Exact size">{size ? `${whole.format(size)} bytes` : null}</Fact>
      <Fact label="Aspect ratio">{width && height ? ratioOf(width, height) : null}</Fact>
      <Fact label="Data rate" title="The average of the whole file">
        {size && seconds ? speedOf((size * 8) / seconds) : null}
      </Fact>
      <Fact label="Video codec">{file?.video && displayName(file.video.codec)}</Fact>
      <Fact label="Sound codec">{file?.sound && displayName(file.sound.codec)}</Fact>
      <Fact label="Sample rate">
        {file?.sound?.rate ? `${plain(file.sound.rate / 1000)} kHz` : null}
      </Fact>
      <Fact label="Sound channels">
        {channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : channels || null}
      </Fact>
      <Checksum id={a.id} />
    </dl>
  )
}
