#!/bin/sh
# Builds the core with Signal on macOS and Linux into core/bin. Windows: build-signal.ps1.
#
# Signal needs libsignal, a Rust library. This script builds it once as a static library and links
# the core against it, so the result is one file, as in the normal build. See docs/signal.md.
#
# You need: Go, Rust (stable), git, a C and C++ compiler, cmake, protoc and libclang.
#   macOS:   xcode-select --install; brew install cmake protobuf
#   Debian:  apt install build-essential cmake protobuf-compiler libclang-dev
#
# Settings, all optional:
#   WORK     where libsignal is built (default: ~/.cache/atrium-signal-build)
#   VERSION  version number to build in
#   GOARCH   another processor, on macOS only: amd64 or arm64
#   STATIC   1 links everything in, for Alpine: that core runs on every Linux
set -eu
core="$(cd "$(dirname "$0")/.." && pwd)"
work="${WORK:-$HOME/.cache/atrium-signal-build}"
goos="$(go env GOOS)"
goarch="${GOARCH:-$(go env GOARCH)}"
host="$(go env GOHOSTARCH)"
cd "$core"

# The Go module says which libsignal it was written for.
go mod download go.mau.fi/mautrix-signal
module="$(go list -m -f '{{.Dir}}' go.mau.fi/mautrix-signal)"
tag="$(sed -n 's/.*Version = "\(v[0-9.]*\)".*/\1/p' "$module/pkg/libsignalgo/signalversion/version.go")"
[ -n "$tag" ] || { echo "The libsignal version is not in the Go module" >&2; exit 1; }

target=""
if [ "$goos" = darwin ]; then
  export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
  case "$goarch" in
    amd64) target=x86_64-apple-darwin; arch=x86_64 ;;
    arm64) target=aarch64-apple-darwin; arch=arm64 ;;
  esac
  export CGO_CFLAGS="-arch $arch" CGO_CXXFLAGS="-arch $arch"
  export CGO_LDFLAGS="-arch $arch -framework Security -framework SystemConfiguration -framework CoreFoundation"
elif [ "$goarch" != "$host" ]; then
  echo "Building for another processor only works on macOS" >&2
  exit 1
fi

source="$work/libsignal-$tag"
lib="$source/target/${target:+$target/}release"
if [ ! -f "$lib/libsignal_ffi.a" ]; then
  mkdir -p "$work"
  if [ ! -d "$source" ]; then
    git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$tag" https://github.com/signalapp/libsignal "$source"
  fi
  echo "Building libsignal $tag"
  (
    cd "$source"
    # The repository names an exact Rust version; any recent stable one works.
    export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-stable}" CARGO_PROFILE_RELEASE_LTO=thin
    if [ "$goos" = linux ]; then export RUSTFLAGS="-Ctarget-feature=-crt-static"; fi
    if [ -n "$target" ]; then rustup target add "$target"; fi
    cargo build -p libsignal-ffi --release ${target:+--target "$target"}
  )
fi

echo "Building the core"
flags="-s -w"
tags="signal,goolm"
if [ "${STATIC:-}" = 1 ]; then
  flags="$flags -linkmode external -extldflags -static"
  tags="$tags,netgo,osusergo"
fi
if [ -n "${VERSION:-}" ]; then
  flags="$flags -X github.com/IAMichan/atrium/core/internal/version.Version=$VERSION"
fi
export CGO_ENABLED=1 GOARCH="$goarch" LIBRARY_PATH="$lib${LIBRARY_PATH:+:$LIBRARY_PATH}"
mkdir -p bin
go build -trimpath -tags "$tags" -ldflags "$flags" -o bin/atriumd ./cmd/atriumd
# What AI agents start: small, and without the connectors.
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w${VERSION:+ -X github.com/IAMichan/atrium/core/internal/version.Version=$VERSION}" -o bin/atrium-agent ./cmd/atrium-agent
if [ "$goarch" = "$host" ]; then
  ./bin/atriumd --version
  # Every connector starts, Signal included, and the encryption works on this system. With
  # -trimpath the packages compiled above are used again; -count=1 because Go does not see it when
  # only libsignal changed.
  go test -trimpath -count=1 -tags "$tags" -ldflags "$flags" -run TestEveryConnectorStarts ./internal/bridges
  go test -trimpath -count=1 -tags "$tags" -ldflags "$flags" go.mau.fi/mautrix-signal/pkg/libsignalgo
fi
echo "Done: $core/bin/atriumd"
