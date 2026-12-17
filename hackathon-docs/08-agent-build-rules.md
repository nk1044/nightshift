# Hard Constraints for the Coding Agent

These rules come straight from the hackathon's requirements. Breaking one can disqualify the project. Follow them in all generated code.

## Must
1. **Runtime is Omega.** The agent team uses `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory`, on Node.js 22.18+.
2. **Never install `@omega/*` packages.** Use only the `@future-agi/*` scope.
3. **At least 2 cooperating agents with clear, distinct roles**, such as planner/worker/verifier or triager/fixer. Roles should be easy to see in the code and in the logs.
4. **Crash-safe progress.** Save state after every step, using Omega's durable runs or file-backed store (see cookbook `39-crash-safe-workflow`). On restart:
   - resume from the last saved step
   - **never redo completed work**, so steps must be idempotent or skipped when done
   - log something like `resumed from step N of M`
5. **Timestamped logs in `runs/`.** Create one file per run, for example `runs/2026-12-21T22-00-00Z.log` or `.jsonl`. Every line gets an ISO timestamp, agent name, step, and outcome. Make them human-readable, because judges read them.
6. **Fully unattended.** No prompts for human input during a run. If a human decision is needed, record it as "Needs you: ..." in the morning report and move on.
7. **Code changes go through Tirion.** Agents call Tirion headless (`tirion --prompt "..."`, see cookbook `52-supervise-cli-subagents`) to make changes.
8. **SonarQube gates every change.** Agents read SonarQube results through the API or the SonarQube MCP server, and **nothing merges unless the quality gate passes**. Prefer opening PRs for human approval over pushing straight to the default branch.
9. **Scheduling.** The team must be able to run overnight on a schedule (see cookbook `41-nightly-scheduled-agent`), and it must keep running for at least 6 hours.
10. **Morning report.** At the end of a run, produce a short and honest summary: what was done, what failed, crash and resume events, gate status, and what needs a human.

## Tirion + `.env*` files (IMPORTANT)
- **Never read, cat, grep or open any file whose name starts with `.env`** (`.env`, `.env.*`). With the Claude Code provider, Tirion treats `.env*` as sensitive and moves the command to the background, which breaks the session ("Claude Code stopped before it answered"). This was reproduced on 2026-12-17.
- The example config is **`env.example`** (no leading dot). Read that one.
- Code loads `.env` at runtime with `process.loadEnvFile()`. The agent never needs to look inside it.

## Repo hygiene
- Include a `README.md` covering what the agents do, the architecture and roles, setup, how to run, how to run the pull-the-plug test, and a **list of AI tools used besides Tirion**.
- Include a `LICENSE` with an open-source license.
- Include `env.example` with placeholder values only. **Never commit real secrets.** `.env` goes in `.gitignore`.
- Keep the SonarQube quality gate on `main` green. Fix new issues right away and don't let coverage or duplication slip.
- Don't add employer code or data.

## Don't
- Don't fake or edit logs, and don't stage the demo. Both mean disqualification.
- Don't block on stdin or interactive prompts during a run.
- Don't add dependencies from unknown scopes.
