# Starter prompt for Tirion

Paste the prompt below into Tirion, run from this folder. Fill in `<CHORE>` first. Ideas are in `hackathon-docs/02-challenge-and-ideas.md`.

---

Read AGENTS.md and everything in hackathon-docs/ first, especially 08-agent-build-rules.md, and follow those rules.

Create a Node.js (TypeScript) Omega agent team in this folder. The repo files are already here: README.md, LICENSE, .gitignore, .env.example, and runs/. Update them as needed, but don't delete them.

- Install only `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` from npm. Never install anything from the `@omega` scope.
- Use https://github.com/future-agi/omega as the reference, especially these cookbook recipes:
  - 39-crash-safe-workflow
  - 41-nightly-scheduled-agent
  - 46-planner-solver-verifier-team
  - 52-supervise-cli-subagents
- The chore: <CHORE>, run against the GitHub repo in TARGET_REPO.
- Build at least two cooperating agents with clear, distinct roles.
- Agents hand every code change to Tirion headless (`tirion --prompt`). They read SonarQube Cloud results (SONAR_* env vars), and nothing merges unless the quality gate passes. Open PRs for human approval instead of pushing to the default branch.
- Save progress after every step, so a restart resumes from the last saved step and never redoes finished work. Log "resumed from step N of M".
- Write a timestamped, human-readable log for each run to runs/.
- The agents must never wait for human input during a run.
- At the end of each run, write a morning report: what was done, what failed, crash/resume events, gate status, and "Needs you" items.
- Add npm scripts for a single run, the nightly schedule, lint, and test. Add tests.
- Fill in the TODO sections of README.md.

Plan first and show me the plan. Then build, and keep SonarQube passing.
