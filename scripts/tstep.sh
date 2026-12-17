#!/usr/bin/env bash
# Developer helper: run one Tirion build step headless, and resume automatically when the
# provider connection drops ("Claude Code stopped before it answered").
# Usage: scripts/tstep.sh "your prompt"      or      scripts/tstep.sh @prompt-file.md
set -u
PROMPT="${1:?usage: scripts/tstep.sh \"prompt\" | @file}"
RETRIES="${TSTEP_RETRIES:-5}"
WAIT="${TSTEP_WAIT:-20}"

tirion --prompt "$PROMPT" --mode build && exit 0
for i in $(seq 1 "$RETRIES"); do
  echo "== tstep: retry $i/$RETRIES in ${WAIT}s (resuming the same session)"
  sleep "$WAIT"
  tirion --continue --prompt "Continue exactly where you stopped. Don't redo finished work." --mode build && exit 0
done
echo "== tstep: gave up after $RETRIES retries. Resume by hand: tirion sessions list, then tirion --resume <id>" >&2
exit 1
