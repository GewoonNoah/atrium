# meowcaller in Atrium

This is [meowcaller](https://github.com/purpshell/meowcaller), the WhatsApp call protocol in pure
Go, at commit `59cb69003f2b08f104786cb2d36c94f59e792eaa` (8 December 2026). MIT, see `LICENSE`.

Changed here:

- It imports `go.mau.fi/whatsmeow` instead of the `hypermeow` fork, because the bridge library of
  Atrium has its own `whatsmeow` client and Go sees the two as different types.
- **There is no MLow.** Upstream has a Go version of MLow, the codec of Meta that WhatsApp prefers.
  It says that it follows Meta's own source and tables, and nobody here can give a licence for that,
  so the folder `mlow` must not come along. Calls use standard Opus (RFC 6716) from `pion/opus`
  instead, see `codec.go`. A WhatsApp app does that by itself for a device that does not announce
  MLow, so `signaling/stanza.go` never announces it.
- The examples, the tools for researchers, the tests and their recordings are left out.

To take a newer version: copy the Go files without `mlow`, keep the changes above, replace the import
paths, and run the tests of that version against the versions in `core/go.mod` before leaving them out
again.
