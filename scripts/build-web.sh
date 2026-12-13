#!/usr/bin/env sh
# Stamped single-page web export. CI provides GITHUB_SHA; locally the current commit is used.
set -e
EXPO_PUBLIC_BUILD_SHA="${GITHUB_SHA:-$(git rev-parse HEAD)}"
EXPO_PUBLIC_BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export EXPO_PUBLIC_BUILD_SHA EXPO_PUBLIC_BUILD_TIME
npx expo export --platform web
node scripts/write-version.mjs
