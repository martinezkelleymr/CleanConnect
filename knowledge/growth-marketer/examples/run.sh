#!/usr/bin/env bash
# Checks that the worked examples follow Sol's honesty rules, then runs the checker's own tests. No network.
set -euo pipefail
cd "$(dirname "$0")"
node 04-claims-check.mjs
node --test 04-claims-check.test.mjs
