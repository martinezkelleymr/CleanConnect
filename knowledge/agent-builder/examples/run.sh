#!/usr/bin/env bash
# Validates the example agent and skill with the Claude Code CLI, then checks the skill's rounding example.
set -euo pipefail
cd "$(dirname "$0")"
claude plugin validate agents
claude plugin validate skills
node -e 'const f=Math.floor((17500*700+5000)/10000), g=Math.floor((13050*700+5000)/10000); if (f!==1225||g!==914) process.exit(1); console.log("PASS: money-in-cents example values", f, g)'
