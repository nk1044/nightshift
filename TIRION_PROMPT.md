# Prompts for Tirion

**How to run:** each step's prompt is also saved as its own file in `prompts/tirion/step-<x>.md`. Run `scripts/tstep.sh "@$PWD/prompts/tirion/step-a.md"`, which resumes automatically when the connection drops, or start `tirion` and paste the prompt. Use one prompt per session. After each step, Tirion updates `docs/PROGRESS.md`.

Rules for every prompt: never run `tirion` inside a Tirion session (write the command into `scripts/` and ask me to run it), keep chat replies short, and put long output in files.

---

## Step A: MVP core (pure logic and adapters)
```
Read AGENTS.md, then hackathon-docs/09-project-plan.md (section 0 "MVP scope" comes first; the
rest is "later"), hackathon-docs/08-agent-build-rules.md, docs/PLAN.md and docs/PROGRESS.md if it exists.
Support files are already prepared: config/rule-tiers.json, config/verify.json, config/local-gate.json, prompts/fixer-task.md,
templates/morning-report.md, test/fixtures/sonar/*.json (real API responses). Use them as they are.

Build the MVP core in TypeScript (Node 22 type stripping, node --test):
1. src/config.ts: load and validate .env and config/*.json.
2. src/domain/: the state machine (queued→fixing→committed→pushed→pr_open→gate_pending→passed|failed|skipped),
   the Scout filter and ordering (tiers, skip paths, existing night-crew PRs, cap), and the gate decision (auto→ready,
   careful→careful-review only; the gate is LOCAL per config/local-gate.json, not SonarQube PR analysis). Keep these pure.
3. src/adapters/: sonar.ts (fetch), github.ts (gh CLI), git.ts, tirion.ts (spawn, with retry on
   "Claude Code stopped before it answered" and exit 75), verify.ts (uses config/verify.json), local-gate.ts (ESLint before/after per config/local-gate.json). Inject exec and fetch.
4. Unit tests for all of the above, using test/fixtures/sonar. Add npm scripts lint and test.
No Omega workflow wiring yet. That's step B. Update docs/PROGRESS.md at the end.
```

## Step B: Omega workflow, run loop, logs
```
Read docs/PROGRESS.md. Wire the MVP into one Omega workflow (recipe 39 style, @future-agi/omega-core):
scout → per issue [fix → verify → commit → push → open PR (normal, not draft) → gate] → report.
Use a per-issue ledger in .omega/runs/<runId>/ledger.json, saved after every transition. Each side effect
checks first whether it's already done. Resume an unfinished run on start and log "RESUMED … from step n/m".
Logs go to runs/<ISO>/run.log and events.jsonl, with a heartbeat every 10 minutes, and watch mode until RUN_UNTIL.
Render the morning report from templates/morning-report.md. Add the npm script night:run.
Don't run it yet. Write scripts/try-one.sh (MAX_FIXES_PER_NIGHT=1) for me to run. Update docs/PROGRESS.md.
```

## Step C: pull-the-plug test
```
Read docs/PROGRESS.md. Write scripts/pull-the-plug.sh. It starts night:run, kills it with kill -9 during
each state (fixing, committed, pushed, pr_open, gate_pending), and restarts it. Then it checks from
events.jsonl that no issue was fixed twice and no PR was duplicated. Fix anything that fails. I'll run
the script myself. Update docs/PROGRESS.md.
```

## Step D: README
```
Fill in every TODO in README.md with the real architecture (include a Mermaid diagram), setup, run commands,
and pull-the-plug instructions. Keep the "AI tools used" section accurate.
```
