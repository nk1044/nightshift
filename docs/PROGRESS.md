# Progress

## Step A: MVP core (complete)

Plain TypeScript on Node 22 type stripping. No Omega wiring yet (step B).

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
- `npm test` (`node --test "test/**/*.test.ts"`): 123 passed, 0 failed.
- `npm run lint` (`eslint . && tsc --noEmit`): clean. The 18 eslint-plugin-sonarjs errors (cognitive complexity, nested template literals, nested ternaries, super-linear regexes, clear-text protocols in test data) were fixed in code. `eslint.config.js` is unchanged and no rule is disabled globally. The one suppression is in `test/config.test.ts`, where the `http://` webhook URL is the input being rejected.

## NOT verified

- `config/eslint.gate.mjs` has not been checked against real ESLint output. The `sonarjs.configs.recommended.rules` access and the plugin rule ids (`sonarjs/x-powered-by`, `sonarjs/super-linear-regex`, `sonarjs/no-clear-text-protocols`) must be checked against eslint-plugin-sonarjs v4. Compare with the line-for-line results recorded in `config/local-gate.json`.
- The `tirion`, `gh` and `git` adapters have only been tested against fakes, not the real CLIs.
- The exact `--build-provider-profile` value is unsettled (`claude_code` vs `claude-plan`); it is optional via `TIRION_PROVIDER_PROFILE`.

## Next (step B)

Omega workflows (scout and crew graphs), the orchestrator and lock, durable ledger and journal, run logger and heartbeat, the Reporter, and the `night:run` CLI.
