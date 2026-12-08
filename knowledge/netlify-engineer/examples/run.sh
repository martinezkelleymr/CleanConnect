#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
python3 -I 01_check_netlify_toml.py netlify.toml
node --test 02-agent-job.test.mjs
