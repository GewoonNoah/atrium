#!/bin/bash
# Run in core/. CI checks every command, a release needs only the two downloads.
# On a pull request with installers one versioned build does both jobs.
set -euo pipefail

target="$1"
version="${2:-}"
export CGO_ENABLED=0 GOOS="${target%-*}" GOARCH="${target#*-}"

vet=false
case "$target" in
  linux-amd64|darwin-arm64|windows-amd64)
    if [ -z "$version" ] || [ "${CHECK_CORE:-}" = true ]; then vet=true; fi
    ;;
esac
commands=(./cmd/atriumd ./cmd/atrium-sync)
if [ -z "$version" ] || [ "$vet" = true ]; then commands=(./cmd/...); fi
flags="-s -w"
if [ -n "$version" ]; then flags+=" -X github.com/IAMichan/atrium/core/internal/version.Version=$version"; fi

mkdir -p dist/bin
go build -trimpath -ldflags "$flags" -o dist/bin/ "${commands[@]}"
if [ "$vet" = true ]; then go vet -trimpath ./...; fi
