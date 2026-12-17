Read docs/PROGRESS.md. Write scripts/pull-the-plug.sh. It starts night:run, kills it with kill -9 during
each state (fixing, committed, pushed, pr_open, gate_pending), and restarts it. Then it checks from
events.jsonl that no issue was fixed twice and no PR was duplicated. Fix anything that fails. I'll run
the script myself. Update docs/PROGRESS.md.
