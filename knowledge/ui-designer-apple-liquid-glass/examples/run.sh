#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node --test 02-contrast.test.mjs
