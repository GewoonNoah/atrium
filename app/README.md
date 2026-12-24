# Atrium desktop app

Electron, React 19 and TypeScript. The app starts the Go core (`atriumd`) as a child process and
talks to it over HTTP and WebSocket on `127.0.0.1`. See [../docs/architecture.md](../docs/architecture.md).

```
src/main       main process: windows, tray, settings, secrets, AI, GIFs, updates, core supervisor
src/main/util  pure helpers (URL checks, file names, versions, settings), unit tested
src/preload    the bridge that is exposed to the page as window.atrium
src/shared     the contract (ipc.ts) and the content security policy
src/renderer   the interface
scripts        drive.mjs (drives the app over DevTools), smoke.mjs, screenshots.mjs, make-icons.cjs,
                make-installer-art.cjs
```

## Run it

```bash
make core            # in the repository root: builds core/bin/atriumd
cd app && npm install && npx install-electron --no   # Electron downloads itself on first use
npm run dev          # hot reload
npm run build && npx electron .   # the built app
```

Needs Node.js 22.12 or newer. Since Electron 44 the `electron` package no longer downloads its
binary in a postinstall script; `npx install-electron --no` (or the first `npx electron .`) does that.

The core binary is found through `ATRIUM_CORE`, then `../core/bin`, and in a packaged app in
`resources/core`. `ATRIUM_CORE_ARGS="--demo"` starts the core with fictional sample chats and no networks.
A packaged app ignores both variables unless `--atrium-dev` is on its command line, so another
program cannot swap the core through the environment.
Settings, secrets and the database live in the Electron user data folder; `--user-data-dir=<folder>`
starts a separate copy.

## Check it

| Command               | What it does                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`            | Unit tests (vitest)                                                                                                                                                                                                                                              |
| `npm run typecheck`   | TypeScript for the main process and the interface                                                                                                                                                                                                                |
| `npm run lint`        | ESLint                                                                                                                                                                                                                                                           |
| `npm run smoke`       | Starts the app on the demo core, opens a chat, sends a message, waits for the reply, searches, and fails on any console error. Exit code 1 on failure, so CI can use it. `ATRIUM_OUT=out-x` tests a build in another folder, `ATRIUM_EXE=<path>` a packaged app. |
| `npm run screenshots` | Writes the light and dark screenshots to `../docs/images`                                                                                                                                                                                                        |

`smoke` and `screenshots` need `npm run build` and `make core` first. On Linux without a display use
`xvfb-run -a npm run smoke`.

## Package it

```bash
make core                       # the core for the machine you build on, in core/bin
npm run build
npm run dist:win                # NSIS installer and a portable exe
npm run dist:mac                # dmg and zip
npm run dist:linux              # AppImage and deb
npx electron-builder --win --dir   # only the unpacked app, quick to test
```

## Updates

`src/main/update.ts` picks the newest release on GitHub (betas only with **Get betas** in Settings, About; that is on by itself for someone who installed a beta, and stays on after an update to a stable version) and then does what this kind of copy can do:

| Copy                                                    | What happens                                                                                                                                                                                                                              |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows installer (.exe)                                | electron-updater downloads and checks it; installs on "Restart to update" or on quit, in a window that only shows progress, and opens Atrium again. Installed for all users, Windows asks for permission and it does not install on quit. |
| Linux AppImage                                          | electron-updater replaces the file.                                                                                                                                                                                                       |
| macOS                                                   | Own steps, because the builds are not signed by Apple: download the zip, check it against `SHA256SUMS` and with `codesign --verify`, swap the app and keep the old one until the new one is in place.                                     |
| .msi, portable, .deb, a Mac app that cannot be replaced | Says that a version is available and opens the download.                                                                                                                                                                                  |

The checks prove that a file is the one on the release and arrived whole, not who made it.

Restart to update looks once more first, so a release that came out after the download goes in instead of a second update after the restart. While a download waits, the app looks every 30 minutes instead of every 4 hours.

On Windows the app leaves `update-installing.json` in its data folder before the installer starts. A copy started while that installer runs is still the old version: it shows a notification and quits, so the installer can replace its files (`src/main/util/installing.ts`).

To try it, `scripts/update-test.mjs` serves a folder with a next version on 127.0.0.1 and updates an installed copy. A packaged app only listens to `ATRIUM_UPDATE_FEED=http://127.0.0.1:<port>` when started with `--atrium-dev`. Read the top of the script before running it on your own computer: the updated app restarts with its normal profile.

The result is in `release/`. To install without a wizard use `Atrium-win-x64.exe /S`
(add `/D=<folder>` as the last argument to choose the folder). In Git Bash run it with
`MSYS_NO_PATHCONV=1` or from PowerShell: Git Bash rewrites `/S` into a path, the installer then
starts its wizard and waits for a click, which looks like a hang. The config is [electron-builder.yml](electron-builder.yml): app id
`chat.atrium.app`, the core is copied to `resources/core`, the icons to `resources/resources`.
`scripts/before-pack.cjs` stops the build with a clear message when the core is missing. For another
platform, cross-compile with `make core-dist` and copy that build into `core/bin` before packaging
(the core is plain Go, but electron-builder can only make a dmg on a Mac).

**The builds are not signed.** Windows SmartScreen and macOS Gatekeeper will warn on first start.
Signing needs a certificate: set `CSC_LINK` and `CSC_KEY_PASSWORD` (and the Apple notarization
variables) when you have them. Nothing in the app depends on it.

The packed app has its Electron fuses set (see `electronFuses` in the config): it cannot run as a
plain Node program (`ELECTRON_RUN_AS_NODE`), ignores `NODE_OPTIONS` and `--inspect`, encrypts its
cookies and loads code only from its asar. To debug the main process use a dev build
(`npx electron --inspect=9229 .`); a packaged app can still be driven for tests with
`--remote-debugging-port` and `--atrium-dev`.

The icons come from the logo in `src/renderer/src/components/Logo.tsx`. After changing it, run
`npm run icons` (uses Electron itself, nothing to install) to rewrite `build/` and `resources/`, and
`npm run installer-art` for the pictures of the installers.

**The installers.** The pages of the Windows wizard (and of the uninstaller) are in
[build/installer.nsh](build/installer.nsh), with their texts in English, Dutch, German, French and
Spanish; the wizard is always in English, whatever language Windows has. `installer-progress.nsh` is the percentage and the list of steps, `installer-extract.nsh` replaces
the unpacking of electron-builder to count the bytes; after an update of electron-builder compare it with
`extractUsing7za` there. electron-builder does the rest of the installing itself. The Mac disk image is set up under `dmg` in
`electron-builder.yml`; the places of the icons there must match the picture. To try the wizard without
touching an Atrium you use, build with another `appId` and `productName`: an installer with the same
`appId` replaces the installed one.

## What lives where

- **Settings for the computer** (`desktop-settings.json`): tray, start at login, global shortcut and proxy.
  Written atomically; a broken file falls back to the defaults. A proxy URL with a password is stored
  encrypted; the page only ever sees the password as `***`. The proxy goes to the core as `HTTP_PROXY`,
  `HTTPS_PROXY` and `ALL_PROXY` (with `NO_PROXY=127.0.0.1,localhost`), the core restarts when it changes,
  and the app itself never sends `127.0.0.1` or private addresses through it.
- **Keys** (`secrets.json`): the AI and GIPHY keys, encrypted with the operating system keychain
  (`safeStorage`). When that is not available Atrium refuses to store them instead of writing plain text.
  Keys never go back to the page and never into logs. The AI key is saved together with the origin
  (scheme, host and port) of the service address it was saved for and is sent only there; a key goes
  over plain http only to this computer. After changing the address, save the key again.
- **Changes that need a click**: a new proxy is confirmed in a native dialog of the main process that
  shows the host, so a compromised page cannot redirect your traffic. The page cannot click it for
  itself. Shortcuts and start at login stay one click.
- **Window size and place** (`window-state.json`), checked against the screens that are connected.

- **The speech model** (`speech/`): downloaded from Hugging Face after a click, at a fixed revision and with a
  fixed SHA-256 for each file (`src/main/speech/model.ts`). It runs in a process of its own
  (`src/main/speech/worker.ts`, onnxruntime on the processor: the native one from
  `onnxruntime-node`, or WebAssembly where that does not load), which ends after a minute without
  work because the model takes about 2 GB of memory. The page only decodes the sound.

## Security

The page runs with `contextIsolation`, `sandbox` and a strict content security policy. Every IPC
message is checked: the sender must be the app's own top-level page, and the arguments are validated.
Navigation is blocked, links open in the browser, and only the microphone and the camera (for calls) are
allowed for the app's own origin. Sign-in windows are separate, empty sessions that are wiped on close, and look like a
plain Chrome to the sign-in page. They read cookies only from the domain the network asked for (on a
dot boundary, default the host of the sign-in page), run scripts and read storage only while the page
is on that domain, and always show the current host in the title. Media downloads and transcription only accept media URLs of the app's
own core.
