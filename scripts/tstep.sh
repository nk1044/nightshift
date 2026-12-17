#!/usr/bin/env bash
# Developer helper: run one Tirion build step headless. When the provider connection drops
# ("Claude Code stopped before it answered"), retry in a FRESH session: resuming a broken
# session keeps failing. The retry tells Tirion to check what is already done first.
# Usage: scripts/tstep.sh "your prompt"      or      scripts/tstep.sh @/abs/path/prompt.md
set -u
PROMPT="${1:-}"
if [ -z "$PROMPT" ]; then echo "usage: scripts/tstep.sh \"prompt\" | @/abs/path/file.md" >&2; exit 2; fi
RETRIES="${TSTEP_RETRIES:-5}"
WAIT="${TSTEP_WAIT:-20}"

RETRY_PREFIX="RETRY: an earlier session working on this task was cut off by a provider error.
First check what is already done (git status, git diff --stat, docs/PROGRESS.md), and don't redo finished work.
Keep each shell command short and in the foreground. Then continue this task:"

if [[ "$PROMPT" == @* ]]; then
  TASK_TEXT="$(cat "${PROMPT#@}")"
else
  TASK_TEXT="$PROMPT"
fi

tirion --prompt "$PROMPT" --mode build && exit 0
for i in $(seq 1 "$RETRIES"); do
  echo "== tstep: retry $i/$RETRIES in ${WAIT}s (fresh session)"
  sleep "$WAIT"
  tirion --prompt "$RETRY_PREFIX

$TASK_TEXT" --mode build && exit 0
done
echo "== tstep: gave up after $RETRIES retries." >&2
exit 1
