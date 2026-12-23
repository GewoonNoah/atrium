# Signal

The Signal connector ([mautrix-signal](https://github.com/mautrix/signal)) works in Atrium and is in the installers. Its encryption comes from [libsignal](https://github.com/signalapp/libsignal), a Rust library, so the core needs a C compiler for it. The rest of the core is pure Go (`CGO_ENABLED=0`), which is why one computer can build it for every system. Signal is therefore behind the build tag `signal`: without it, as in `make core` and the separate core downloads, the network is listed as "Coming later" and nothing else changes.

## Windows

You need Go, Rust (rustup, stable), git, and Visual Studio 2022 or 2026 or its Build Tools with "Desktop development with C++". Then:

```powershell
powershell -ExecutionPolicy Bypass -File core\scripts\build-signal.ps1
```

The script gets the other tools (portable, checked by SHA-256, nothing is installed), builds libsignal as `signal_ffi.dll` and the core against it. The first run takes about ten minutes and 3 GB in `%LOCALAPPDATA%\atrium-signal-build`; later runs only build the core. The result is `core/bin/atriumd.exe` and `core/bin/signal_ffi.dll`. Keep the two together: the core does not start without the DLL. `npm run dev` and `npm run dist` pick both up.

## macOS and Linux

You need Go, Rust (stable), git, a C and C++ compiler, cmake, protoc and, on Linux, libclang. Then:

```sh
sh core/scripts/build-signal.sh
```

It builds libsignal once as a static library in `~/.cache/atrium-signal-build` and links the core against it, so `core/bin/atriumd` is one file. On a Mac, `GOARCH=amd64` or `GOARCH=arm64` builds for the other processor. On Alpine, `STATIC=1` links everything in, and that core runs on every Linux; the release is built that way.

## Tests

`go test -tags signal,goolm ./internal/bridges` with the same environment also starts the Signal connector. `go test -tags signal,goolm go.mau.fi/mautrix-signal/pkg/libsignalgo` runs the encryption tests against the library you built.

## Releases

The `app-core` jobs in `.github/workflows/build.yml` build the core for the installers, each on its own system: Windows x64, macOS on both processors and Linux x64. From scratch that takes 10 to 20 minutes, most of it libsignal. The `signal` jobs of `ci.yml` do that once on `main` and cache the library and the compiled connectors until the connectors or the scripts change; a release and a pull request then only read those caches and need a minute or two. The separate core downloads (`atrium-core-*`) are the pure Go build, without Signal.

## Good to know

- You link Atrium like Signal Desktop: on your phone, Settings, Linked devices, Link a new device. Signal allows a limited number of linked devices.
- A linked device starts with the history your phone offers while linking; what is not offered stays on the phone.
- View-once photos and videos are not kept, unless you turn that on in Settings, Privacy. The chat shows that there was one.
