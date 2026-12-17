# Progress

## Step A: MVP core (complete)

Plain TypeScript on Node 22 type stripping. Omega wiring is in step B below.

| Area | Files | Notes |
|---|---|---|
| Config | `src/config.ts` | `.env` via `process.loadEnvFile` (`loadDotEnv`), `parseEnv`, and validators for `config/rule-tiers.json`, `verify.json`, `local-gate.json`. All problems are reported at once in a `ConfigError`. |
| Domain (pure) | `src/domain/state-machine.ts` | `queued → fixing → committed → pushed → pr_open → gate_pending → passed \| failed \| skipped`. `fail` from any live state, `skip` only from queued/fixing, terminal states accept nothing. |
| | `src/domain/scout-filter.ts` | Tiers (report-only wins, unlisted = report-only), skip paths, non-open/duplicate issues, existing `night-crew/<key>` PRs, order auto → careful → effort → stable tie-break, cap. |
| | `src/domain/gate-decision.ts` | Local gate: target rule count must drop, no rule may rise. auto+pass → `night-crew:ready`; careful+pass → `night-crew:careful-review` only. Rules with no local equivalent pass on the Fixer's verify and say "will be confirmed by SonarQube on merge". |
| | `glob.ts`, `naming.ts`, `types.ts` | Helpers. |
| Adapters (exec / fetch injected) | `sonar.ts` | Issues (paginated), rule description (HTML → text), PR list, quality gate. 429/5xx/network errors are `retryable`. |
| | `github.ts`, `git.ts` | `gh` and `git` wrappers with the idempotency probes from plan §4 (`findOpenPrForBranch`, `findIssueCommit`, `remoteBranchSha`). |
| | `tirion.ts` | Headless command from plan §3, minimal env (real HOME, no tokens), empty stdin. Exit 75 or "Claude Code stopped before it answered" → up to 2 retries in a fresh session with backoff, then `provider_unavailable` (never `failed`). 130/143/timeout → `timeout`. |
| | `verify.ts` | Per `config/verify.json`: nearest `package.json`, overrides, then test → `tsc --noEmit` → build → lint → `node --check`. Install cached per package. Dockerfile-only changes are skipped. |
| | `local-gate.ts`, `config/eslint.gate.mjs` | ESLint (sonarjs + jsx-a11y) before/after per changed file via stdin, using our own config. A tooling failure throws; it never passes silently. |
| | `exec.ts` | The `Exec` seam and a real implementation (no shell, timeout, never rejects). |
| Tests | `test/*.test.ts` | 123 tests, using the real fixtures in `test/fixtures/sonar`. |

`env.example` now matches plan §7: the LLM API keys are removed, and `MAX_FILES_PER_FIX` and `TIRION_PROVIDER_PROFILE` are added.

## Verified

- Dev dependencies are installed.
- `npm test` (`node --test "test/**/*.test.ts"`): 141 passed, 0 failed (after step B).
- `npm run lint` (`eslint . && tsc --noEmit`): clean (after step B).
- Step B: the Omega workflow was run keyless with the fake world in tests, including a kill at each checkpoint and a resume. The 18 eslint-plugin-sonarjs errors (cognitive complexity, nested template literals, nested ternaries, super-linear regexes, clear-text protocols in test data) were fixed in code. `eslint.config.js` is unchanged and no rule is disabled globally. The one suppression is in `test/config.test.ts`, where the `http://` webhook URL is the input being rejected.

## NOT verified

- `config/eslint.gate.mjs` has not been checked against real ESLint output. The `sonarjs.configs.recommended.rules` access and the plugin rule ids (`sonarjs/x-powered-by`, `sonarjs/super-linear-regex`, `sonarjs/no-clear-text-protocols`) must be checked against eslint-plugin-sonarjs v4. Compare with the line-for-line results recorded in `config/local-gate.json`.
- The `tirion`, `gh` and `git` adapters have only been tested against fakes, not the real CLIs.
- **Step B has never run against the real world:** not the real `tirion`, `gh`, `git push`, SonarQube, or a real `kill -9` of the process. `scripts/try-one.sh` is the first real run. Watch mode and the 30 min tick are not covered by tests. The Tirion call that was in flight at a kill is re-run in full (nothing stops it from being killed half-way), which costs one extra Tirion call.
- Omega prints `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` once per process (expected, see plan §3b): there is no durable tool journal, and the ledger probes cover that gap.
- HTTPS clone and push use whatever git credentials the machine has. If pushes ask for a password, run `gh auth setup-git`.
- The exact `--build-provider-profile` value is unsettled (`claude_code` vs `claude-plan`); it is optional via `TIRION_PROVIDER_PROFILE`.

## Next

Step C and later: the pull-the-plug test on the real run, `night:schedule`, and the next-night "confirmed by SonarQube" check. First, you run `scripts/try-one.sh` (see Step B below).

## Step B: one Omega workflow (code complete, NOT yet run for real)

`npm run night:run` runs one Omega workflow (`@future-agi/omega-core`, no model key): `scout → per issue [fix → verify → commit → push → open_pr → gate] → report`. Every node is a plain tool step. Tirion, called by the Fixer, is the only model user.

| Area | Files | Notes |
|---|---|---|
| Agents and workflow | `src/crew.ts` | Scout, Fixer, Gatekeeper and Reporter handlers and the graph. The graph is static: `MAX_FIXES_PER_NIGHT` lanes of 6 nodes, and a lane with no issue does nothing. That keeps Omega's graph fingerprint stable across a restart. An unexpected error fails that one issue, never the night. |
| Run lifecycle | `src/orchestrator.ts` | One-process lock (`.omega/night-run.lock`, a dead owner is taken over), resume-or-start, the workflow, watch mode until `RUN_UNTIL` (a pass every 30 min: main's quality gate, our PRs' states, count of new eligible issues; these are only logged, they are picked up the next run), final report. `RUN_UNTIL` is the next local HH:MM after the start. |
| Durable state | `src/ledger.ts` | `.omega/runs/<runId>/ledger.json`, tmp file + rename after every transition. `checkpoint.json` (Omega's checkpoint, written the same way) sits next to it. |
| Logs | `src/run-log.ts` | `runs/<runId>/run.log` (`ISO [Agent] step=… issue=… outcome=… :: message`) and `events.jsonl`. Append-only. Heartbeat every 10 min. |
| Report | `src/report.ts`, `src/domain/template.ts` | Renders `templates/morning-report.md` from the ledger. An unknown `{{variable}}` is an error. |
| CLI | `src/cli/night-run.ts`, `scripts/try-one.sh` | Preflight (git, `gh auth status`, tirion, eslint), clone if missing, then `runNight`. `--no-watch` skips watch mode. SIGINT/SIGTERM leave the ledger as it is, so the next start resumes. |

**Idempotency (each handler does this, in order):** read the ledger, probe the real world, then act and save. The probes: a `night-crew(<key>):` commit on the branch (skip Tirion), `ls-remote` equals our sha (skip push), `gh pr list --head` (reuse the PR). If the ledger says Tirion ran (`tirionDone`) it is not called again. A fix that was interrupted mid-Tirion has no `tirionDone`, so the tree is reset and Tirion runs again. Only the verified files are committed (`git commit -- <paths>`), and the diff guard fails an issue that touches more than `MAX_FILES_PER_FIX` files, a lockfile or a `.env*` file.

**Resume:** an unfinished ledger (`status: running`) is continued on the next start. The log gets `RESUMED run=<id> from step n/m (issue <key>, state <state>)` (n = the first node the checkpoint had not run) and the ledger gets a resume event for the report. A run whose workflow itself failed is marked `failed` and not resumed.

**Provider drops:** Tirion's retries (exit 75 / "stopped before it answered") are in `tirion.ts`. After the retries the issue becomes `skipped (provider_unavailable)`, never `failed`. The next Tirion call waits a 10 min cool-down. The next night's Scout picks the issue up again.

**Gate:** after the push and the PR, the local gate decides the labels (auto → `night-crew:ready`, careful → `night-crew:careful-review` only). PRs are normal, not draft. A failed gate adds `night-crew:gate-failed` and turns the PR into a draft.

### Tests (step B)

`test/crew.test.ts`, `test/night-support.test.ts`, with an in-memory git/GitHub/Sonar/Tirion in `test/crew-world.ts`. They include a kill at every checkpoint, both before and after that checkpoint is saved, and then a resume. In each case the commit, push, PR and Tirion call counts stay at exactly one per issue. They also cover `runNight` resuming a killed run (the `RESUMED … from step n/m` line and the report), the lock, the log format, the heartbeat, and the real report template.

### Try it

```bash
scripts/try-one.sh      # MAX_FIXES_PER_NIGHT=1, --no-watch; creates a real branch and PR on TARGET_REPO
```

The PR is opened for real. It prints the run log, report and ledger paths and the morning report at the end. If you stop it, run it again: it resumes.

Needs: `.env` filled in, `gh auth login` plus git credentials for HTTPS pushes (`gh auth setup-git`), the `tirion` CLI, `npm install`.
