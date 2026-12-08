#!/usr/bin/env bash
# Needs Node 22, `npm install` in knowledge/ (axe-core) and Playwright with Chromium.
set -euo pipefail
cd "$(dirname "$0")"
node 02-accessible-form.e2e.mjs
