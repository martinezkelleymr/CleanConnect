#!/usr/bin/env bash
# Needs `npm install` in knowledge/ (@playwright/test 1.63.0 matches the installed Chromium; axe-core).
set -euo pipefail
cd "$(dirname "$0")"
npx playwright test --config playwright.config.mjs --trace off
