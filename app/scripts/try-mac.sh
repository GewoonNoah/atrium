#!/bin/bash
# Install and check the actual archive, on a Mac of the right architecture.
set -euo pipefail

files="$1"
arch="$2"
kind="$3"
mkdir -p "$RUNNER_TEMP/$kind"
case "$kind" in
  dmg)
    hdiutil attach -nobrowse -readonly -mountpoint "$RUNNER_TEMP/mnt" "$files/Atrium-mac-$arch.dmg"
    cp -R "$RUNNER_TEMP/mnt/Atrium.app" "$RUNNER_TEMP/dmg/"
    hdiutil detach "$RUNNER_TEMP/mnt"
    ;;
  zip) ditto -xk "$files/Atrium-mac-$arch.zip" "$RUNNER_TEMP/zip" ;;
  *) exit 2 ;;
esac
app="$RUNNER_TEMP/$kind/Atrium.app"
codesign --verify --deep --strict "$app"
ATRIUM_EXE="$app/Contents/MacOS/Atrium" node "$(dirname "$0")/smoke.mjs"
