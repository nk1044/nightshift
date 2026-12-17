# Night Crew: build plan (awaiting approval)

Status: **plan only. No code, installs or config changes have been made.**
Sources: `AGENTS.md`, `hackathon-docs/*`, Omega docs and cookbook 39, 41, 46, 52 under `reference/omega/`.

## 0. Findings that shape the design

1. `reference/omega/` holds docs and examples only, with no package source. Every API signature below comes from the docs. Step 1 of the build installs the three packages, checks each API against the real `.d.ts` files, and runs a keyless spike of workflow resume and journal replay before any real code.
2. The current `.env.example` lists `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `OLLAMA_BASE_URL`. That contradicts "Tirion is the only model". They will be removed and the plan §8 keys added.
3. `runs/` is intentionally not gitignored (it is a deliverable). Omega state and the target clone live in `.omega/` and `workspace/`, which are ignored. Only logs and the morning report go in `runs/`.
4. Node 22.23 strips TypeScript types natively, so there is no `tsx` and no build step. This implies `erasableSyntaxOnly`, `.ts` import extensions and no enums. `node --test` provides tests and lcov coverage with no extra package.
5. Keeping this repo's SonarQube gate green needs: real coverage on new code, a CI workflow that runs the scanner with `sonar-project.properties`, and a `SONAR_TOKEN` secret in the GitHub repo (only the owner can add it).
6. Tirion prepends piped stdin to the prompt. The Fixer uses `--prompt @file` and gives the child an empty stdin. The spike confirms this.
7. `tirion providers list` shows the profile as `claude_code`, while doc 07 says `claude-plan`. The spike settles the exact `--build-provider-profile` value with `tirion doctor`. It is read from `TIRION_PROVIDER_PROFILE`.

## 1. How Omega maps to the four roles

| Role | Omega construct | Model? |
|---|---|---|
| **Scout** | Tool step in a `scout` workflow. Calls the SonarQube API, applies `config/rule-tiers.json`, drops test and generated files, drops issues that already have an open `night-crew/*` PR, orders auto then careful then by effort, caps at `MAX_FIXES_PER_NIGHT`. Report-only issues are carried into the report as "Needs you". | No |
| **Fixer** | Per-issue activity steps. Tirion runs as a CLI worker via `CommandSubagentRunner` in a `LocalSandbox` (recipe 52). | **Tirion only** |
| **Gatekeeper** | `push`, `open draft PR`, `poll gate`, `decide` activities. The decision is a pure function. | No |
| **Reporter** | Last workflow node. Renders `morning-report.md` from the ledger and events. Optional Discord webhook post. | No |

Recipe 46's `defineTeam` needs model agents, so it is not used. Only its planner, solver, verifier role split is borrowed. The roles are steps in `defineWorkflow` graphs and every log line is tagged with the role name.

### Two layers of durability

- **Layer 1, workflow checkpoints (coarse; recipe 39).**
  - `scout` workflow: `input → scout → output`.
  - `crew` workflow: `input → issue:<k1> … issue:<kN> → watch → report → output`. It is rebuilt on resume from the frozen queue in the scout output.
  - One node per issue is the "step" in `RESUMED … from step n/m`.
- **Layer 2, per-issue durable-task journal (fine; `make-side-effects-idempotent.md`).**
  - Inside each issue node, `runOmegaDurableTaskEpoch` runs the activities `fix → commit → push → open_pr → gate`.
  - Epoch id is `<runId>:<issueKey>`.
  - A succeeded activity is replayed from the journal and its handler is not called again.
  - An interrupted activity goes through `planOmegaDurableTaskRecovery` and `takeOverStepIds`.
  - Each handler also probes the real world first (§2).

Handlers never throw on domain failures (failed verify, failed gate). They return `{ outcome: "failed", reason }`, because a thrown error makes the journal epoch `failed` and un-retryable.

## 2. State machine and persistence

States: `queued → fixing → committed → pushed → pr_open → gate_pending → passed | failed | skipped`.
The transitions are a pure reducer, `transition(state, event)`. Illegal moves throw. State is saved after every transition.

| Step | Idempotency probe, run before the side effect |
|---|---|
| `fix` | If branch `night-crew/<key>` exists with a `night-crew(<key>)` commit, jump to `committed`. Otherwise run Tirion on a clean branch, then the diff guard and verify. On failure: `git reset --hard && git clean -fd`, mark `failed`, return to the base branch. |
| `commit` | The harness commits, never Tirion. Message: `night-crew(<key>): <rule>` plus a trailer. |
| `push` | `git ls-remote` for the branch. The push itself is idempotent. |
| `open_pr` | `gh pr list --head night-crew/<key>` reuses an existing PR. New PRs are opened as **drafts**. |
| `gate` | Polling is safe to repeat. Pass: mark ready and add labels. Fail: back to draft, label `night-crew:gate-failed`, comment the reason. Nothing is closed or deleted. |

### Where it is persisted

- `.omega/runs/<runId>/scout.checkpoint.json` and `crew.checkpoint.json`: written atomically (tmp + rename) from the `workflow.checkpointed` event.
- `.omega/runs/<runId>/journal.json`: `FileOmegaDurableTaskJournalStore`.
- `.omega/runs/<runId>/manifest.json`: run id, start time, `untilAt`, config snapshot, status.
- `.omega/runs/<runId>/ledger.json`: per-issue state and facts (branch, sha, PR number, gate result), saved after every transition.
- One run per night. `runId` is the ISO timestamp. `night:run` and `night:schedule` first look for an unfinished manifest and resume it, and start a new run only if none exists.
- Single-flight lock with a pid-liveness check. After `kill -9` the stale lock is recognised and taken over.

### Resume

`RESUMED run=<id> from step <n>/<m> (issue <key>, state <state>)`. `n` is the completed crew nodes, `m` the total. Finished issues are never redone.

### Tirion exit codes

- 0: done. Then the diff guard and verification.
- 75: provider connection lost. Retry with backoff, up to 3 times. If it still fails, stop fixing for the night and mark the remaining issues `skipped(quota)`. The run does not crash.
- 1: `failed(tirion)`.
- 130 or 143: `failed(timeout)`.

### Logging (`runs/<ISO>/`)

- `run.log`: one readable line per event, `ts | agent | issue | from→to | message`.
- `events.jsonl`: the same events as JSON.
- `morning-report.md`: written at the end.
- Heartbeat every 10 minutes from a process-level timer, so it covers Tirion calls, gate polls and watch mode.
- Logs are append-only. Nothing rewrites them.

### Watch mode

The `watch` node re-polls gates of PRs still `gate_pending` every 30 minutes until `untilAt`, which is stored in the manifest so it survives a restart. It also records new SonarQube issues on main as "new since Scout" and does not fix them, so quota is not spent outside the cap.

## 3. The exact Tirion command

The Fixer writes `<runDir>/tirion/<issueKey>.prompt.md` containing the rule key and description (`/api/rules/show`), file, line and message, and the instructions: smallest possible change, no git commands, no new dependencies, no network, do not touch unrelated files.

```bash
tirion --cd <WORKSPACE_DIR>/<repo> \
  --prompt @<abs runDir>/tirion/<issueKey>.prompt.md \
  --mode build --access workspace --prompt-permission-mode fail-on-ask \
  --build-provider-profile $TIRION_PROVIDER_PROFILE \
  --format result-json --result-file <abs runDir>/tirion/<issueKey>.result.json \
  --timeout $TIRION_TIMEOUT_SECONDS --max-model-requests $TIRION_MAX_MODEL_REQUESTS --quiet
```

- Sandbox: `LocalSandbox` with `inheritEnv: false`. The child gets PATH, HOME (the real one, needed for Tirion's login) and TMPDIR. It gets no `SONAR_TOKEN` or `GITHUB_TOKEN`. Stdin is empty.
- After Tirion returns, the harness checks `.outcome.status`, runs the diff guard (only files inside the issue's package, at most `MAX_FILES_PER_FIX`, default 3), then verification: the package's tests, then `tsc --noEmit`, then its build, with `config/verify.json` overrides.

## 4. Omega APIs and where each comes from

| API | Used for | Source |
|---|---|---|
| `defineWorkflow`, `inputStep`, `toolStep`, `outputStep`, `tool` | scout and crew graphs | Recipe 39; `resume-after-a-crash.md` |
| `AgentWorkflowRunner` (`run`, `resume`, `onEvent`) | run and resume | Recipe 39; `resume-after-a-crash.md` |
| `workflow.checkpointed` event with atomic saver | Layer 1 checkpoints | Recipe 39 §3 |
| `OmegaRuntime`, `ToolRegistry`, `ProviderRegistry` (empty) | keyless runner | Recipe 39 |
| `FileOmegaDurableTaskJournalStore`, `runOmegaDurableTaskEpoch`, `replayOmegaDurableTaskEpoch`, `planOmegaDurableTaskRecovery` | Layer 2 per-issue journal | `make-side-effects-idempotent.md` |
| `CommandSubagentRunner`, `createShellSubagentProfile`, `LocalSandbox` | Tirion as worker | Recipe 52 §1 |
| `SubagentSupervisor`, `FileSubagentSessionStore` | durable Tirion sessions, cancel on timeout | Recipe 52 §2 |
| `runDueOmegaDurableTaskSchedules` with a custom queue port that starts or resumes the night's run | `night:schedule` | `schedule-a-nightly-agent.md`; recipe 41 |
| `@future-agi/omega-sdk`, `@future-agi/omega-memory` | installed because the rules require them. Imported only where they do real work; the README will say so if they end up unused. | `08-agent-build-rules.md` §1 |

Expected warning: `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` when tool steps run with no tool journal. The Layer 2 journal covers the side effects, so it stays as a documented limit.

### Scheduling

- `night:schedule` is a foreground loop that ticks every minute and starts the night's run when due. The same tick resumes an unfinished run, so a crash heals itself.
- The README also gives a cron or launchd entry for the same tick.
- A daily cadence is a fixed 24 hours in UTC, so `lastRunAt` is anchored to the configured start time.
- The Mac must not sleep. The README documents `caffeinate -i`.

## 5. File layout

```
package.json  tsconfig.json  eslint.config.js  sonar-project.properties
.github/workflows/ci.yml          lint + test (lcov) + Sonar scan
config/rule-tiers.json  config/verify.json
src/
  config.ts                       .env via process.loadEnvFile, validated
  cli/run.ts  cli/schedule.ts     night:run, night:schedule
  crew/workflows.ts               scout + crew graphs
  crew/orchestrator.ts            start-or-resume, RESUMED log, lock, heartbeat
  agents/scout.ts fixer.ts gatekeeper.ts reporter.ts
  domain/state-machine.ts scout-filter.ts gate-decision.ts   (pure)
  adapters/sonar.ts github.ts git.ts tirion.ts verify.ts     (injected exec/fetch)
  durable/checkpoint-store.ts journal.ts lock.ts
  log/run-logger.ts               run.log, events.jsonl, heartbeat
test/  scout-filter · state-machine · resume · gate-decision · adapters
```

## 6. Tests and npm scripts

Tests run with `node --test`:

- Scout filter: tiers, ordering, cap, test and generated files, skipping issues with an existing PR.
- State machine: legal and illegal transitions.
- Resume: a child process is killed mid-step. The resumed run does not redo finished issues, and side-effect counters stay at 1.
- Gatekeeper decision: a pure table.
- Adapters, with injected fakes, so new-code coverage stays high.

Scripts:

- `night:run`: `node src/cli/run.ts`
- `night:schedule`: `node src/cli/schedule.ts`
- `lint`: `eslint . && tsc --noEmit`
- `test`: `node --test --experimental-test-coverage --test-reporter=lcov`

## 7. Config (`.env.example`)

Removed: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OLLAMA_BASE_URL`.
Kept or added: `GITHUB_TOKEN`, `TARGET_REPO`, `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_HOST_URL`, `TARGET_SONAR_PROJECT_KEY`, `WORKSPACE_DIR`, `RUN_LOG_DIR`, `MORNING_REPORT_WEBHOOK_URL`, `MAX_FIXES_PER_NIGHT=12`, `RUN_UNTIL=07:00`, `TIRION_MAX_MODEL_REQUESTS=25`, `TIRION_TIMEOUT_SECONDS=900`.
New keys beyond plan §8: `TIRION_PROVIDER_PROFILE`, `MAX_FILES_PER_FIX=3`.
The old `SONAR_PROJECT_KEY` is replaced by `TARGET_SONAR_PROJECT_KEY` (the target's project). This repo's own key is `nk1044_nightshift`, used only in `sonar-project.properties` and CI.

## 8. Build order after approval

1. Install the three `@future-agi/*` packages, check the real types, run the keyless resume and journal spike.
2. Pure domain code and its tests: state machine, Scout filter, gate decision.
3. Adapters, durable layer, run logger.
4. Workflows, orchestrator, the two CLIs, npm scripts.
5. `.env.example`, CI and Sonar config. Run `lint` and `test` and show the results.

## 9. Open questions

1. **Go-ahead** to start step 1 (installs the three packages and runs the spike).
2. **Careful-tier PRs:** when the gate passes, do they also get `night-crew:ready`? The plan says yes, and they always keep `night-crew:careful-review`. The alternative is that only the review label marks them.
3. **Repo secret:** `SONAR_TOKEN` must be added to the GitHub repo by the owner for the CI scan.
