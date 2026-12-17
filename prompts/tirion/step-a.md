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
