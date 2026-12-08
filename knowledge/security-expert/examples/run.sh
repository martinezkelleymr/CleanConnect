#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node --test 01-console-session.test.mjs
