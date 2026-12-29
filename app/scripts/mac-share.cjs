// Puts Atrium in the share menu of macOS: compiles the share extension (build/mac-share) into the
// packed app, before electron-builder signs the app around it. Needs the command line tools of Xcode.
const { execFileSync } = require('node:child_process')
const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' })
const CPU = { x64: 'x86_64', arm64: 'arm64' }

exports.default = async function macShare({ electronPlatformName, appOutDir, arch, packager }) {
  if (electronPlatformName !== 'darwin') return
  const source = join(packager.projectDir, 'build', 'mac-share')
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents')
  const bundle = join(app, 'PlugIns', 'AtriumShare.appex')
  const contents = join(bundle, 'Contents')
  mkdirSync(join(contents, 'MacOS'), { recursive: true })
  mkdirSync(join(contents, 'Resources'), { recursive: true })

  const plist = readFileSync(join(source, 'Info.plist'), 'utf8')
  const version = packager.appInfo.version
  writeFileSync(join(contents, 'Info.plist'), plist.replaceAll('VERSION', version))
  copyFileSync(join(app, 'Resources', 'icon.icns'), join(contents, 'Resources', 'icon.icns'))

  const binary = join(contents, 'MacOS', 'AtriumShare')
  if (process.env.ATRIUM_SHARE_BINARY) {
    copyFileSync(process.env.ATRIUM_SHARE_BINARY, binary)
  } else {
    const { Arch } = require('electron-builder')
    compileShare(source, Arch[arch], binary)
  }
  // macOS only loads extensions with a sandbox. electron-builder would sign it without
  // (mac.signIgnore in electron-builder.yml).
  run('codesign', [
    ...['--force', '--sign', '-', '--entitlements', join(source, 'entitlements.plist')],
    bundle,
  ])
}

// CI builds the same executable for the release and the disposable update.
// The two bundles still get their own version, resources and signature.
function compileShare(source, arch, binary) {
  // An extension has no main of its own: the system starts it in NSExtensionMain.
  run('xcrun', [
    ...['-sdk', 'macosx', 'swiftc', '-O', '-swift-version', '5', '-parse-as-library'],
    ...['-target', `${CPU[arch]}-apple-macos12.0`, '-module-name', 'AtriumShare'],
    ...['-application-extension', '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain'],
    ...['-o', binary, join(source, 'ShareController.swift')],
  ])
}

if (require.main === module) {
  compileShare(join(__dirname, '../build/mac-share'), process.argv[2], process.argv[3])
}
