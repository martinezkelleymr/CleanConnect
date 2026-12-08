#!/usr/bin/env bash
# Needs `npm install` in knowledge/ (stripe). No network calls.
set -euo pipefail
cd "$(dirname "$0")"
node --test 01-fees.test.mjs 02-webhook.test.mjs
