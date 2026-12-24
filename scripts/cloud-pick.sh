#!/bin/sh
# Decides whether Atrium in the cloud gets a new version, for cloud.yml:
#   scripts/cloud-pick.sh <commit that is live, or "unknown"> <"true" when started by hand>
# Prints go, and with go=true also sha and version. Fails when it cannot be sure that the newest beta
# has everything that is live.
set -eu
live="$1"
by_hand="$2"

fail() {
  echo "::error::$1" >&2
  exit 1
}

# The newest beta, not the newest tag: a stable version is made of an older beta.
tag="$(git for-each-ref --sort=-creatordate --count=1 --format='%(refname:short)' 'refs/tags/v*-beta.*')"
[ -n "$tag" ] || fail "There is no beta."
sha="$(git rev-parse "$tag^{commit}")"

if [ "$live" = unknown ]; then
  [ "$by_hand" = true ] || fail "The version that is live was uploaded by hand. Check that $tag has everything that is in it, and start this workflow by hand."
else
  git merge-base --is-ancestor "$live" "$sha" || fail "$tag does not have everything of $live, which is live."
  if git diff --quiet "$live" "$sha" -- core ':(exclude)core/*_test.go'; then
    echo "The core did not change since the version that is live." >&2
    echo "go=false"
    exit 0
  fi
fi
echo "go=true"
echo "sha=$sha"
echo "version=${tag#v}"
