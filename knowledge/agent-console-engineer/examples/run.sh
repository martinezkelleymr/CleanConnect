#!/usr/bin/env bash
# Needs Node 22 and `npm install` in knowledge/ (for @anthropic-ai/sdk). No real API calls.
set -euo pipefail
cd "$(dirname "$0")"
node --test 01-chat-stream.test.mjs 02-path-policy.test.mjs 03-commit-to-main.test.mjs
