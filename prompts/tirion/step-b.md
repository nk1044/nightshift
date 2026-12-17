Read docs/PROGRESS.md. Wire the MVP into one Omega workflow (recipe 39 style, @future-agi/omega-core):
scout → per issue [fix → verify → commit → push → open PR (normal, not draft) → gate] → report.
Use a per-issue ledger in .omega/runs/<runId>/ledger.json, saved after every transition. Each side effect
checks first whether it's already done. Resume an unfinished run on start and log "RESUMED … from step n/m".
Logs go to runs/<ISO>/run.log and events.jsonl, with a heartbeat every 10 minutes, and watch mode until RUN_UNTIL.
Render the morning report from templates/morning-report.md. Add the npm script night:run.
Don't run it yet. Write scripts/try-one.sh (MAX_FIXES_PER_NIGHT=1) for me to run. Update docs/PROGRESS.md.
