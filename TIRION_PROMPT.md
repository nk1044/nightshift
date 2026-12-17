# Prompts for Tirion

Run `tirion` in this folder and paste **Prompt 1**. Review the plan it shows you, and paste it into Claude Code for a second opinion if you like. Then let it build. Later prompts are for the following sessions.

---

## Prompt 1: plan and scaffold

Read AGENTS.md, then everything in hackathon-docs/. The most important files are 09-project-plan.md, which describes what we are building, and 08-agent-build-rules.md, which lists the hard rules. Follow both exactly.

We're building **Night Crew**, an Omega agent team that fixes SonarQube tech debt overnight on the repo in TARGET_REPO. It has four roles: Scout, Fixer, Gatekeeper and Reporter. The Fixer calls you, Tirion, headless for every code change. Nothing is marked ready unless the SonarQube quality gate passes on the PR.

Constraints:
- Use Node.js 22 and TypeScript. Install only `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory`. **Never install anything from the `@omega` scope.**
- Omega's docs and examples are cloned locally at `reference/omega/`. Read them there, not on the web. Before designing anything, read:
  - `reference/omega/docs/public-docs/get-started/coding-agents.md`
  - these cookbook recipes in `reference/omega/examples/cookbook/`:
    - `39-crash-safe-workflow`
    - `41-nightly-scheduled-agent`
    - `46-planner-solver-verifier-team`
    - `52-supervise-cli-subagents`
  - these docs in `reference/omega/docs/public-docs/how-to/workflows/`:
    - `resume-after-a-crash.md`
    - `make-side-effects-idempotent.md`
    - `schedule-a-nightly-agent.md`
- The recipes import from `@omega/core`, which is a name used only inside Omega's own repo. In our code always use `@future-agi/omega-core`, and don't import the cookbook's `_shared` helpers. Section 3b of the plan has the other findings.
- We have **no LLM API key**. Our only model access is through Tirion, which runs on a Claude plan. As section 3b explains, Scout, Gatekeeper and Reporter are plain workflow steps, and the Fixer runs Tirion as a CLI worker in the style of recipe 52. Tirion must be the only model the system uses.
- Durable state goes through Omega, with every step idempotent as described in plan section 4. On restart, log `RESUMED … from step n/m`, and never redo finished issues.
- Logs go to `runs/<ISO-timestamp>/`: `run.log`, `events.jsonl`, and `morning-report.md`. Write a heartbeat every 10 minutes.
- Read all configuration from `.env`. Update `.env.example` with the new keys from plan section 8. Never commit secrets.
- Add `npm` scripts: `night:run` (one run), `night:schedule` (nightly), `lint`, `test`. Add unit tests for the Scout filter, the state machine and resume logic, and the Gatekeeper decision.
- Keep the SonarQube quality gate on this repo green.

First, show me a plan that covers:
1. how Omega maps to the four roles
2. the state machine and where it is persisted
3. the exact `tirion --prompt` command the Fixer will run
4. which Omega APIs you'll use, with the doc or recipe each one comes from
5. the file layout

Wait for my approval before writing any code.

---

## Prompt 2: build the first working version (after the plan is approved)
Build the plan you proposed. Get one issue working end to end against TARGET_REPO, from Scout through Fixer and Gatekeeper to Reporter, with MAX_FIXES_PER_NIGHT=1. Run it and show me the run log.

## Prompt 3: pull-the-plug hardening
Add a test script that starts a run and kills it with `kill -9` during each state (fixing, committed, pushed, pr_open, gate_pending), then restarts it. Prove from the logs that no issue is fixed twice and no PR is duplicated. Fix anything that fails.

## Prompt 4: morning report
Improve `morning-report.md` so that it is clear, honest about failures, and useful. Include counts, each PR with its gate status and link, crash and resume events, the quota used, and a "Needs you" list. Optionally post it to MORNING_REPORT_WEBHOOK_URL, formatted for Discord.

## Prompt 5: README
Fill in every TODO in README.md using the real architecture, setup steps, run commands and pull-the-plug instructions. Add a Mermaid diagram of the agents.
