#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node 01-unit-economics.mjs
node --test 01-unit-economics.test.mjs
