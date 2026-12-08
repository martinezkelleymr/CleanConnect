#!/usr/bin/env bash
# Runs every runnable example in knowledge/*/examples. No real Claude, GitHub, Stripe or Supabase calls.
# Needs: Node 22, `npm install` in this folder, PostgreSQL 16 binaries (supabase example),
# Playwright with Chromium (pwa, ux, qa examples), Python 3.11+ (netlify example), Claude Code CLI (agent-builder).
set -uo pipefail
cd "$(dirname "$0")"
failed=()
for script in */examples/run.sh; do
  agent=${script%%/*}
  echo "=== $agent ==="
  if bash "$script"; then echo "--- $agent: PASS"; else echo "--- $agent: FAIL"; failed+=("$agent"); fi
done
if [ ${#failed[@]} -eq 0 ]; then echo "ALL EXAMPLES PASSED"; else echo "FAILED: ${failed[*]}"; exit 1; fi
