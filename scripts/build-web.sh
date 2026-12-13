#!/usr/bin/env sh
# Stamped single-page web export. CI sets BUILD_SHA (the PR head commit on pull requests,
# where GITHUB_SHA is a temporary merge commit); otherwise GITHUB_SHA, then the local commit.
set -e
EXPO_PUBLIC_BUILD_SHA="${BUILD_SHA:-${GITHUB_SHA:-$(git rev-parse HEAD)}}"
EXPO_PUBLIC_BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export EXPO_PUBLIC_BUILD_SHA EXPO_PUBLIC_BUILD_TIME
npx expo export --platform web
node scripts/write-version.mjs
node scripts/build-sw.mjs
