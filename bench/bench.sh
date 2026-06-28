#!/usr/bin/env bash
# Single-click runner for the React+Python quality+token benchmark.
#
# Generates a disposable target repo, installs its deps ONCE, then sweeps
# baseline vs trim with the hidden-oracle grader and writes REPORT.md.
#
# Uses your existing `claude` subscription via `claude -p` — NO API key needed.
# Extra args (e.g. --trials, --model, --budget) pass straight through to run.js.
#
# Defaults: Sonnet 4.6, --trials 3.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
TARGET="${TARGET:-/tmp/trim-webapp}"

echo "==> Generating disposable target at $TARGET (harness git-resets it between runs)"
echo "    This directory is throwaway — do not put real work here."
node "$ROOT/scripts/make-target.js" --suite webapp --dest "$TARGET" --force

echo "==> Installing backend deps (python venv) once"
( cd "$TARGET/backend" \
  && python3 -m venv .venv \
  && .venv/bin/pip install -q --upgrade pip \
  && .venv/bin/pip install -q -r requirements.txt )

echo "==> Installing frontend deps (npm) once"
( cd "$TARGET/frontend" && npm install --silent )

echo "==> Running sweep (baseline vs trim)"
node "$ROOT/bench/run.js" \
  --target "$TARGET" \
  --config "$ROOT/bench/suite-webapp.json" \
  --variants baseline,trim \
  "$@"

echo "==> Analysis"
node "$ROOT/bench/analyze.js"

echo "==> Markdown report"
node "$ROOT/bench/report-md.js"

echo ""
echo "REPORT.md written to: $ROOT/bench/REPORT.md"
echo "Target dir $TARGET is disposable; delete it whenever."
