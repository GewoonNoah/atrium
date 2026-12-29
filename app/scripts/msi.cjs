// WiX compresses each embedded cabinet on one thread. Use several cabinets
// and a medium compression window so one large file cannot hold up the build.
const { readFileSync, writeFileSync } = require('node:fs')

exports.default = function splitCabinets(project) {
  const xml = readFileSync(project, 'utf8')
  const template = '<MediaTemplate CompressionLevel="high" EmbedCab="yes"/>'
  const cabinets =
    '<MediaTemplate CompressionLevel="medium" EmbedCab="yes" MaximumUncompressedMediaSize="64"/>'
  if (!xml.includes(template)) throw new Error('The WiX cabinet settings have changed')
  writeFileSync(project, xml.replace(template, cabinets))
}
