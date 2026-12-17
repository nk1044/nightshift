# Project Plan: "Night Crew", a tech-debt night shift

This is the chosen idea and its design. Tirion builds from this document. Hackathon rules are in [08-agent-build-rules.md](08-agent-build-rules.md).

---

## 0. ⚡ MVP scope (current priority, decided 2026-12-17)
Build the **smallest version that works end to end** first. Everything else in this document is "later, if time allows". Deadlines: MVP done on 1 issue by **Dec 18–19**, a 6-hour run on **Dec 21**.

**MVP = one Omega workflow:** `scout → [per issue: fix → verify → commit → push → open PR → gate] → report`
- **State:** a per-issue ledger in `.omega/runs/<runId>/ledger.json`, saved after every transition (tmp file + rename). Workflow checkpoints follow recipe 39. Each side effect does an "already done?" check first (section 4). **Skip for now:** the durable-task journal layer, recovery planning, `night:schedule`, omega-memory ranking, Discord, and CI coverage.
- **SonarQube on the nightshift repo:** keep **Automatic Analysis**. There is **no** GitHub Actions scan, so the gate on `main` has no coverage condition. Don't add `sonar-project.properties` or a CI scan workflow.
- **Run loop:** `npm run night:run` processes the queue, then stays in watch mode until `RUN_UNTIL`. That alone is enough for the 6-hour run.
- **Tirion is flaky on the Claude plan.** The Claude Code connection sometimes fails with "Claude Code stopped before it answered", exit code 1. Treat that message, and exit code 75, as **retryable**: retry the same issue up to 2 times, resuming with `--continue` or starting fresh. Only then mark it `failed(tirion)`. Never count a provider drop as a failed fix.

**Files already prepared, outside Tirion (support files, not agent logic):**
| File | Purpose |
|---|---|
| `config/rule-tiers.json` | auto, careful, and report-only rules, plus paths to skip |
| `config/verify.json` | how to verify each `Vercel_Clone` package (checked against its real `package.json` files) |
| `prompts/fixer-task.md` | the task template the Fixer fills in for `tirion --prompt @file` (`{{placeholders}}`) |
| `templates/morning-report.md` | the Morning Report layout (`{{placeholders}}`, `{{#section}}` loops) |
| `config/local-gate.json` | maps SonarQube rules to ESLint rules (sonarjs, jsx-a11y) for the local pre-merge gate |
| `test/fixtures/sonar/*.json` | **real** SonarQube API responses for `nk1044_Vercel_Clone`, used in unit tests (author emails scrubbed) |
| `scripts/tstep.sh` | developer helper that runs a Tirion step headless and auto-resumes when the connection drops |

**Gate (decided 2026-12-17): local SonarJS pre-check, then SonarQube Cloud after merge.**
- SonarQube Cloud on the Free plan **did not analyze PRs** on `nk1044_Vercel_Clone`. Smoke-test PR #2 targets main, and no analysis came after more than 20 minutes, draft or ready, even after a new push. The SonarQube MCP server's local `analyze_code_snippet` returned 0 issues on files with known issues, so it is unusable.
- **Before the PR is marked ready**, the Gatekeeper runs ESLint with SonarSource's official **`eslint-plugin-sonarjs`** and **`eslint-plugin-jsx-a11y`**, using our own config, on the changed files **before and after** the fix. It passes when the target rule no longer fires and no mapped rule fires more often. The mapping and details are in **`config/local-gate.json`**. This was verified to match SonarQube Cloud's issues line for line.
- Rules with no local equivalent (S9383 promises, Docker rules) are gated by the Fixer's verify step only. Their PRs say "will be confirmed by SonarQube on merge".
- **After the human merges**, SonarQube Cloud's main-branch analysis is the final gate. The next night, Scout checks whether each merged fix's issue is gone and the gate on `main` is OK, and reports "✅ confirmed by SonarQube" or "❌ SonarQube still sees it" in the Morning Report.
- Open **normal (non-draft) PRs**. Don't poll `api/project_pull_requests` in the MVP.
- Possible upgrade: SonarQube Cloud's **OSS plan** analyzes PRs on public, OSI-licensed repos. Check whether the organization can switch from Free to OSS under Administration → Billing. If it can, add PR-gate polling as a second check.

## 1. Why this idea

### Our constraints
- The only model access is a **Claude subscription**, used through Tirion's `claude_code` profile. There is no API key, so every model call counts against the plan's usage limit.
- The run happens on a **single Mac with no Docker**, with Node 22 and Java available.
- **SonarQube Cloud is on the Free plan**, so Vortex is not available.
- There are about **6 days**. The run must last **6+ hours unattended** and must survive the **pull-the-plug test**.

### All 9 ideas scored
"Sonar fit" is how central SonarQube is to the idea. It affects the 25-point Tirion/Sonar category and the 20-point "work together" category, which is also the tie-break. "Feasible" means we can build it ourselves. "Demo" means its value is obvious in 3 minutes.

| # | Idea | Sonar fit | Feasible | Demo | Input data is real? | Verdict |
|---|---|---|---|---|---|---|
| 1 | **Tech debt night crew** | ★★★ SonarQube is both the input and the gate | ★★★ only REST APIs, gh, and git | ★★★ issue → PR → gate passed | ✅ any OSS repo already has Sonar issues | **🏆 Pick** |
| 2 | Dependency night watch | ★★ gate only | ★★★ | ★★ | ✅ | Runner-up. Dependabot already does most of this, so it scores lower on "would a team run it" |
| 3 | Flaky test hunter | ★ | ★★ | ★★ | ❌ We would have to plant flaky tests, which risks looking like a staged demo | ✗ |
| 4 | Issue triage desk | ★ | ★★ | ★★ | ❌ A fork has no incoming issues | ✗ |
| 5 | Incident watcher | ★★ | ★ needs a live system and logs | ★★ | ❌ | ✗ |
| 6 | Docs drift fixer | ★ | ★★ | ★ correctness is subjective | ✅ | ✗ |
| 7 | PR babysitter | ★★ | ★★ | ★★ | ❌ Few PRs come in overnight | ✗ |
| 8 | Alert triage | ★★ | ★ needs an alert source | ★ | ❌ | ✗ |
| 9 | Config drift | ★★ | ✗ needs a k8s or Terraform cluster | ★★ | ❌ | ✗ |

### Why #1 wins on the scorecard
| Points | Criterion | How Night Crew scores |
|---|---|---|
| 25 | Tirion + SonarQube | Tirion builds the project, Tirion headless does every fix, and SonarQube supplies both the work list and the gate |
| 25 | Omega | Three clear roles. Each Sonar issue is a durable step, so a restart skips finished issues. The run is long and the log is readable |
| 20 | Work together | This hits the **"Best" tier by design**: Omega agents read SonarQube, pass every change to Tirion, and nothing merges until the quality gate passes |
| 20 | Real team would run it? | It only makes safe fixes from an allowlist, never merges on its own, has a nightly fix limit, and ends with an honest morning report. Teams really do have tech-debt backlogs |
| 10 | Demo | The demo is easy to follow: SonarQube issue → Tirion fix → PR → gate passes, with a crash and resume in the middle |

The **Morning Report bonus** comes for free, because the morning report is already part of the design.

---

## 2. What it does, in one paragraph
Every night, **Night Crew** reads open SonarQube issues on a target repo and keeps only the low-risk ones. For each issue it asks **Tirion** (headless) to make the smallest fix. It runs the repo's tests, opens one PR per fix, and waits for **SonarQube's PR analysis**. It marks the PR *ready* only if the **quality gate passes** and the targeted issue is gone. It never merges anything itself. In the morning it writes a **Morning Report** covering what was fixed, what failed and why, any crash and resume events, and the PRs waiting for a human.

---

## 3. Agents (Omega crew)
The design follows Omega cookbook `46-planner-solver-verifier-team` for the roles, `52-supervise-cli-subagents` for Tirion as a worker, `39-crash-safe-workflow` for durability, and `41-nightly-scheduled-agent` for the schedule.

| Agent | Role | Uses a model? |
|---|---|---|
| **Scout** (planner) | Pulls open SonarQube issues for the target project, sorts them into **risk tiers** (below), skips test and generated files, sorts by effort, and caps the list at `MAX_FIXES_PER_NIGHT`. Writes the queue to durable state | No. A deterministic filter keeps quota for fixes |
| **Fixer** (solver) | For each queued issue: creates a branch `night-crew/<issueKey>` in the workspace clone, calls `tirion --prompt` with the rule description, file, and line, **verifies** the change, and commits. Verification runs the affected package's tests if it has any, otherwise `tsc --noEmit`, otherwise its build or lint. If verification fails, the fix is reverted and recorded as `failed` | Yes, **Tirion** is the only model user |
| **Gatekeeper** (verifier) | Pushes the branch, opens the PR with `gh`, polls SonarQube until the PR analysis finishes, then checks the quality gate and confirms the targeted issue is gone with no new issues. On a pass it labels the PR `night-crew:ready`. On a fail it closes the PR or marks it draft and records why | No. It only makes API checks |
| **Reporter** | At the end of the run, writes `runs/<runId>/morning-report.md` and can optionally post it to a Discord webhook | Optional. A template is enough; at most one Tirion call to write a summary |

**Resolved (see 3b):** Omega workflows run without a model key. Scout, Gatekeeper and Reporter are plain workflow steps, and the Fixer runs Tirion as a CLI subagent. Never require an Anthropic or OpenAI API key.

### Risk tiers (based on `nk1044_Vercel_Clone`'s real issues, 2026-12-17: 62 open issues across 3,475 lines of code)
The rules live in `config/rule-tiers.json`, keyed by the full rule key (for example `javascript:S9383`), so the list can be changed without code changes. Anything not listed is **report-only**.

| Tier | What the crew does | Rules (issue count on the target) |
|---|---|---|
| **auto**: mechanical, low risk | Fix it, verify it, open a PR, mark ready when the gate passes | `javascript:S6853` label without an associated control (8) · `typescript:S6848` click handler on a non-interactive element (4) · `javascript:S5689` Express discloses its version, fixed with `app.disable('x-powered-by')` (3) · `docker:S6500` add `--no-install-recommends` (3) |
| **careful**: real fix, needs a human look | Fix it, verify it, open a PR with the label `night-crew:careful-review` | `javascript:S9383` and `typescript:S9383` unhandled promises; add `await` or `.catch` with logging (21) · `javascript:S8786` regex backtracking (2) · `docker:S6471` run as a non-root `USER` (3) · `docker:S6505` `--ignore-scripts` (3) · `docker:S6470` no recursive `COPY .` (1) · `docker:S8543` lock dependency versions (3) |
| **report-only**: never auto-fixed | Listed under **"Needs you"** in the Morning Report, with a short explanation of each issue | all `jssecurity:*` injection rules (S5145, S5147, S2083, S5131, S6549) · `javascript:S2189` infinite loop, which may be an intentional server loop · `docker:S8482` · `javascript:S5332` clear-text protocol, which may be localhost |

Scout picks issues in this order: **auto first, then careful**. Within each tier it sorts by effort, then caps the list at `MAX_FIXES_PER_NIGHT`.

**Skip any issue that already has an open Night Crew PR**, whether from tonight or an earlier night. Otherwise the crew would fix the same issue again every night until someone merges the PR.

Being honest about the security issues instead of letting the agent try to fix them is part of the "would a real team run this" story.

---

## 3b. Research findings (checked 2026-12-17 against Omega v1.4.2)
- **Local copy:** Omega's docs and examples are cloned at `reference/omega/` (gitignored, read-only). Read the docs there instead of fetching them from the web.
  - **Start with** `reference/omega/docs/public-docs/get-started/coding-agents.md`, which Omega wrote specifically for coding agents.
- **Published packages:** `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, and the `@future-agi/omega` CLI, all at v1.4.2.
- ⚠️ **Import-name trap:** the cookbook recipes import from `@omega/core` and `@omega/core/testing`. Those are names used inside Omega's own monorepo. In our project, **always write `@future-agi/omega-core`** and never install `@omega/*`. The cookbook's `../_shared/fixtures.mjs` helpers are not published, so don't import them.
- **No model key is needed for the orchestration.**
  - Recipe 39 (`defineWorkflow` + `AgentWorkflowRunner`, from core) runs without a key. Workflow steps can be plain code, and only optional agent steps call a model.
  - Recipe 52 (`CommandSubagentRunner`, `SubagentSupervisor`, `createShellSubagentProfile`, `LocalSandbox`) runs a CLI program as a worker and calls no model itself. **This is how the Fixer runs Tirion.**
  - So Scout, Gatekeeper and Reporter can be plain workflow steps, and Tirion is the only model user.
- **Durability:**
  - Checkpoints are saved after each superstep, so finished steps never rerun on resume.
  - However, **the step that was in flight when the process died DOES rerun** unless a durable tool journal is configured. That's why every side effect needs its own idempotency check (section 4).
  - Read `docs/public-docs/how-to/workflows/make-side-effects-idempotent.md`, `resume-after-a-crash.md`, `recover-a-crashed-process.md`, and `save-checkpoints-to-your-own-store.md`. The warning `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` is expected unless a journal is set up.
- **Running Tirion as a worker:**
  - `LocalSandbox` with `inheritEnv: false` passes only PATH, HOME and TMPDIR plus the profile's `env`. Tirion needs the **real HOME** so it can find `~/.tirion` and the Claude Code login. Never point HOME at a temporary folder.
  - Pass only the env vars Tirion needs. Don't pass SONAR_TOKEN or GITHUB_TOKEN to it.
- **Tirion headless command (Fixer):**
  ```bash
  tirion --prompt @<task-file.md> --cd <workspace-clone> --mode build \
    --prompt-permission-mode fail-on-ask --format result-json --result-file <out.json> \
    --timeout $TIRION_TIMEOUT_SECONDS --max-model-requests $TIRION_MAX_MODEL_REQUESTS --quiet
  ```
  - Exit codes: 0 means done, 1 failed, 2 bad command, **75 means the provider connection was lost, so retry with backoff**, and 130/143 mean cancelled or timed out. The result JSON has `.outcome.status` and `.final_text`.
  - Verified: Tirion runs headless on the `claude_code` profile with model `claude-sonnet-5-5`.

## 4. Durable state and pull-the-plug design
- Every issue is tracked through these states: `queued → fixing → committed → pushed → pr_open → gate_pending → passed | failed | skipped`.
- State is saved **after every transition** using Omega's durable store. This is the core of recipe 39.
- **Every step is idempotent**, meaning it is safe to repeat:
  - Before calling Tirion: if the branch already has a Night Crew commit for this issue, skip to `committed`.
  - Before opening a PR: if `gh pr list --head night-crew/<issueKey>` finds one, reuse it.
  - Polling the gate is always safe to repeat.
- On startup, the run loads its state and logs `RESUMED run=<id> from step <n>/<m> (issue <key>, state <state>)`. Finished issues are never redone.
- Tirion exit code **75** means the provider connection was lost. Treat it as "retry later with backoff", not as a failure. If usage limits are hit, the run should **pause and back off**, not crash.

## 5. Run log format (`runs/`)
- Each run gets its own folder, `runs/<ISO-timestamp>/`, containing `run.log` (readable by people), `events.jsonl` (machine-readable), and `morning-report.md`.
- Each log line includes the ISO timestamp, agent name, issue key, state transition, and a short message.
- Include a **heartbeat every 10 minutes** while waiting. This makes the 6-hour unattended span easy to verify.
- **Never** edit or fake logs. Faked logs disqualify the entry.

## 6. Long run, done honestly
- A real night includes waiting: each SonarQube PR analysis takes minutes, and fixes run one after another.
- After the queue is empty, the crew goes into **watch mode**. Every 30 minutes it checks main for new SonarQube issues and the open PRs' gates, until the `RUN_UNTIL` time, for example 07:00.
- Guard the usage quota: set `MAX_FIXES_PER_NIGHT` (start with 10–15), pass `--max-model-requests` and `--timeout` on each Tirion call, and stop fixing when the budget is used up.

## 7. Target repo
- **Chosen: `nk1044/Vercel_Clone`.** It is the user's own public TypeScript project, a monorepo with `api-server/`, `builder-server/`, `deployment-server/`, `frontend/`, and others. Each package has its own `package.json`, and there are **no tests**.
  - The Fixer must find the package that contains the issue's file (the nearest `package.json`), run `npm ci` or `npm install` there once per night (cached), and verify using that package's tests, then `tsc --noEmit`, then its build. Use whichever exists, in that order.
  - Make the verify command configurable for each package in `config/verify.json`, with auto-detection as the default.
- Import the repo into SonarQube Cloud under the organization `nk1044` as a second project. Then set `TARGET_REPO=nk1044/Vercel_Clone` and `TARGET_SONAR_PROJECT_KEY` in `.env`.
- **Day-1 smoke test:** open a small PR on the target and confirm that SonarQube Cloud analyzes it and reports a gate status for it (`api/qualitygates/project_status?projectKey=…&pullRequest=N`). The Free plan *should* analyze PRs on public repos. If it doesn't, the fallback is to gate on branch analysis.

## 8. Config (`.env` additions)
```
TARGET_REPO=nk1044/<fork>
TARGET_SONAR_PROJECT_KEY=nk1044_<fork>
MAX_FIXES_PER_NIGHT=12
RUN_UNTIL=07:00
TIRION_MAX_MODEL_REQUESTS=25
TIRION_TIMEOUT_SECONDS=900
```

## 9. Useful SonarQube Cloud APIs (Bearer `SONAR_TOKEN`)
- `GET /api/issues/search?organization=nk1044&componentKeys=<key>&resolved=false&types=CODE_SMELL&rules=<csv>&ps=100`
- `GET /api/rules/show?organization=nk1044&key=<ruleKey>`: the rule description to include in the Tirion prompt
- `GET /api/project_pull_requests/list?project=<key>`: PR analysis status
- `GET /api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`
- `GET /api/issues/search?...&pullRequest=<n>`: confirms no new issues on the PR

## 10. Timeline
| Day | Goal |
|---|---|
| Dec 17 | Pick and fork the target repo, import it into SonarQube, run the PR smoke test. **Start screen-recording your Tirion sessions** for the demo |
| Dec 18–19 | Tirion builds the Scout, Fixer, Gatekeeper and Reporter end to end on 1–2 issues |
| Dec 20 | Run the pull-the-plug test (`kill -9` in every state), tune the quota limits, and get the nightshift repo's gate green |
| **Dec 21 night** | **First full unattended run of 6+ hours** |
| Dec 22 night | Backup run, in case the first one fails |
| Dec 23 | Cut the demo video (3 minutes or less), finalize the README, submit before 11:59 PM IST |

## 11. Demo script (3 minutes or less)
1. 0:00–0:20: the problem. Tech-debt backlogs never get attention.
2. 0:20–1:00: **Tirion building** Night Crew, with SonarQube checks (from your recordings).
3. 1:00–1:50: the crew at work. Scout picks issues, Tirion fixes one, a PR opens.
4. 1:50–2:20: **Pull the plug.** `kill -9` mid-fix, restart, and the log shows `RESUMED … from step n/m`.
5. 2:20–2:50: the PR with the SonarQube gate **passed**, the Morning Report, and the 6-hour log.
6. 2:50–3:00: wrap-up.
