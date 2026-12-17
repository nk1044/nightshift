#!/usr/bin/env bash
# Try Night Crew on ONE issue, end to end, without watch mode:
#   scout → fix (Tirion) → verify → commit → push → open PR → local gate → report
# This creates a REAL branch and a REAL (normal, non-draft) pull request on TARGET_REPO.
# Night Crew never merges anything.
#
# Usage:  scripts/try-one.sh
# Needs:  .env filled in (see env.example), `gh auth login`, the `tirion` CLI, `npm install` done.
# Resume: if the run is interrupted (Ctrl-C, kill -9), run this script again. It resumes the unfinished run.
set -u
cd "$(dirname "$0")/.." || exit 2

MAX_FIXES_PER_NIGHT=1 npm run --silent night:run -- --no-watch
status=$?

# The newest run folder (run folders are named by their ISO start time).
latest="$(ls -1d runs/*/ 2>/dev/null | sort | tail -n 1)"
if [ -n "$latest" ]; then
  echo
  echo "== Run log:       ${latest}run.log"
  echo "== Events:        ${latest}events.jsonl"
  echo "== Morning report: ${latest}morning-report.md"
  echo "== Ledger:        .omega/runs/$(basename "$latest")/ledger.json"
  if [ -f "${latest}morning-report.md" ]; then
    echo
    cat "${latest}morning-report.md"
  fi
fi
exit "$status"
