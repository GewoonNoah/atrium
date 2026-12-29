const { existsSync } = require('node:fs')
const { join } = require('node:path')

// Vite has bundled the dependencies. The native speech library goes in extraResources.
// There are no node_modules to rebuild or collect for the asar.
exports.beforeBuild = () => false

// Stops the build early, with a clear message, when the core binary is missing.
exports.default = async function beforePack(context) {
  const ext = context.electronPlatformName === 'win32' ? '.exe' : ''
  for (const name of ['atriumd', 'atrium-agent']) {
    const core = join(context.packager.projectDir, '..', 'core', 'bin', name + ext)
    if (existsSync(core)) continue
    throw new Error(
      `The core is missing: ${core}\nBuild it first (make core), or copy the build for ` +
        `${context.electronPlatformName} there (make core-dist).`,
    )
  }
}
