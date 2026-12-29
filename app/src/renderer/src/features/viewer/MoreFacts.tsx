import type { Attachment } from '@/api/types'
import { displayName } from '@/lib/files'
import { dateLocale } from '@/lib/i18n'
import { formatBuild } from '@/lib/time'
import { Checksum, Fact, plain, whole } from './Fact'
import type { ExtraData, PhotoFile } from './photoFile'
import { ratioOf } from './ratio'

const twoDigits = new Intl.NumberFormat(dateLocale, { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat(dateLocale, {
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
})

const COLORS = {
  gray: 'Grayscale',
  full: 'Full color',
  palette: 'Limited palette',
  cmyk: 'CMYK, for print',
}
const ENCODING = {
  baseline: 'From top to bottom',
  progressive: 'Progressive',
  interlaced: 'Interlaced',
}
/** The numbers are those of EXIF. */
const PROGRAM: Record<number, string | undefined> = {
  1: 'Manual',
  2: 'Automatic',
  3: 'Aperture priority',
  4: 'Shutter priority',
  5: 'Creative',
  6: 'Sports',
  7: 'Portrait',
  8: 'Landscape',
}
const METERING: Record<number, string | undefined> = {
  1: 'Average',
  2: 'Center-weighted',
  3: 'Spot',
  4: 'Multi-spot',
  5: 'Whole frame',
  6: 'Partial',
}

const PRINT_DPI = 300
const centimeters = (pixels: number): string => plain((pixels / PRINT_DPI) * 2.54)

/** What only some people look for, below the usual details. */
export function MoreFacts({
  attachment: a,
  size,
  file,
}: {
  attachment: Attachment
  size?: number
  file: PhotoFile | null
}) {
  const width = file?.width || a.width
  const height = file?.height || a.height
  const pixels = width && height ? width * height : 0
  const perPixel = size && pixels ? (size * 8) / pixels : 0
  return (
    <>
      <h3>File</h3>
      <dl>
        <Fact label="File type">{a.mime}</Fact>
        <Fact label="Exact size">{size ? `${whole.format(size)} bytes` : null}</Fact>
        <Fact label="Aspect ratio">{width && height ? ratioOf(width, height) : null}</Fact>
        <Fact label="Data per pixel">{perPixel ? `${twoDigits.format(perPixel)} bits` : null}</Fact>
        <Fact
          label="Print size"
          title="The largest size that is still sharp, at 300 pixels per inch"
        >
          {width && height ? `${centimeters(width)} × ${centimeters(height)} cm` : null}
        </Fact>
        <Fact label="Print density">{file?.density ? `${file.density} dpi` : null}</Fact>
        <Fact label="Colors">{file?.colors && COLORS[file.colors]}</Fact>
        <Fact label="Color profile">{file?.profile && displayName(file.profile)}</Fact>
        <Fact
          label="Color sampling"
          title="4:4:4 keeps the color of every pixel, 4:2:0 one color for every four pixels"
        >
          {file?.chroma}
        </Fact>
        <Fact label="Build-up">{file?.encoding && ENCODING[file.encoding]}</Fact>
        <Fact label="Transparency">
          {file?.alpha === undefined ? null : file.alpha ? 'Yes' : 'No'}
        </Fact>
        <Fact label="Animation">{file?.animated ? 'Yes' : null}</Fact>
        <Checksum id={a.id} />
      </dl>
      {file?.extra && <ExtraFacts extra={file.extra} />}
    </>
  )
}

function ExtraFacts({ extra: e }: { extra: ExtraData }) {
  return (
    <>
      <h3>Recording</h3>
      <dl>
        <Fact label="Program">{e.program && PROGRAM[e.program]}</Fact>
        <Fact label="Exposure correction">
          {e.bias === undefined ? null : `${signed.format(e.bias)} EV`}
        </Fact>
        <Fact label="Light metering">{e.metering && METERING[e.metering]}</Fact>
        <Fact label="White balance">
          {e.manualWhite === undefined ? null : e.manualWhite ? 'Manual' : 'Automatic'}
        </Fact>
        <Fact label="Flash">{e.flash === undefined ? null : e.flash ? 'Yes' : 'No'}</Fact>
        <Fact label="Real focal length" title="Of the lens itself, not converted to a 35 mm camera">
          {e.focal ? `${plain(e.focal)} mm` : null}
        </Fact>
        <Fact label="Digital zoom">{e.zoom && e.zoom > 1 ? `${plain(e.zoom)}×` : null}</Fact>
        <Fact label="Altitude">{e.altitude === undefined ? null : `${plain(e.altitude)} m`}</Fact>
        <Fact label="Direction">{e.direction === undefined ? null : `${plain(e.direction)}°`}</Fact>
        <Fact label="Time zone">{e.zone && `UTC${e.zone}`}</Fact>
        <Fact label="Last changed">{e.editedAt ? formatBuild(e.editedAt) : null}</Fact>
        <Fact label="Serial number">{e.serial && displayName(e.serial)}</Fact>
        <Fact label="Maker">{e.artist && displayName(e.artist)}</Fact>
        <Fact label="Copyright">{e.copyright && displayName(e.copyright)}</Fact>
      </dl>
    </>
  )
}
