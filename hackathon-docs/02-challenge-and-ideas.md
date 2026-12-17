# The Challenge (Problem Statement)

There are **no tracks** and no formal problem statement. There is one challenge:

> Pick a recurring developer chore and build an **overnight Omega agent team** with **Tirion**, so it runs unattended, survives crashes, and only produces changes that pass SonarQube.

## Suggested ideas (from the site)
Every idea assumes it is built with Tirion and runs on Omega.

1. **Tech debt night crew.** Read SonarQube issues, pick the safe ones, hand them to Tirion to fix, and keep the quality gate green.
2. **Dependency night watch.** Find outdated or vulnerable packages and have Tirion update them. A PR opens only when checks pass.
3. **Flaky test hunter.** Rerun tests overnight to find random failures, then have Tirion fix them.
4. **Issue triage desk.** Label new issues, spot duplicates, and reproduce bugs. Tirion drafts fixes for the simple ones.
5. **Overnight incident watcher.** Watch logs and write up what went wrong. Tirion drafts a fix that SonarQube checks, ready for morning approval.
6. **Docs drift fixer.** After each merge, compare the code with the docs and have Tirion update any mismatches.
7. **Pull request babysitter.** When a PR check fails, Tirion fixes it and pushes.
8. **Alert triage desk.** Group noisy alerts. Tirion drafts a fix or runbook update that SonarQube checks.
9. **Config drift checker.** Compare Kubernetes or Terraform config with the running state. Tirion opens a fix PR checked by SonarQube.

## How to win (site's tiers)
| Tier | Meaning |
|---|---|
| **Good** | Built with Tirion and runs on Omega |
| **Better** | The Omega agents also **read SonarQube results and act on them** |
| **Best** | The Omega agents **hand every change to Tirion**, and **nothing merges until SonarQube passes** |

Tips from the site:
- `tirion --prompt "..."` runs Tirion **headless**, so Omega agents can call it as a worker.
- Omega **cookbook recipe 52** (`supervise-cli-subagents`) shows how to run a coding agent as an Omega worker.

## Official starter prompt (paraphrased from the site)
The site suggests pasting a prompt like this into Tirion in an **empty folder**:

> Create a Node.js Omega agent team. Install `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` from npm. **Never install anything from the `@omega` scope.** Use github.com/future-agi/omega as the reference, especially cookbook `39-crash-safe-workflow` and `41-nightly-scheduled-agent`. Build two cooperating agents that do <YOUR CHORE>. Save progress so a restart resumes where it left off. Write a timestamped log to `runs/`. Add a README and `.env.example`. Plan first, then build, and keep SonarQube passing.
