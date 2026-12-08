#!/usr/bin/env bash
# Needs Node 22 and the playwright package with Chromium (pre-installed in CI images).
set -euo pipefail
cd "$(dirname "$0")"
node 01-check-manifest.mjs site/manifest.webmanifest
node --test 01-check-manifest.test.mjs
node 02-offline.e2e.mjs
