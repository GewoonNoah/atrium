#!/bin/bash
# Called in app/ with the locked dependencies installed and the history and tags available.
set -euo pipefail

npm version --no-git-tag-version --allow-same-version "$VERSION"
node ../scripts/changelog.mjs json "$VERSION" > src/renderer/src/changelog.json
npm run build
