# Night Crew: tech debt fixed while you sleep

> Entry for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift) (WeMakeDevs × Sonar × Future AGI).
> Built with **Tirion**, runs on **Omega**, gated by **SonarQube Cloud**.

<!-- SonarQube badge: replace PROJECT_KEY after creating the SonarQube Cloud project -->
<!-- [![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=PROJECT_KEY&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=PROJECT_KEY) -->

## What the agents do
_TODO: the overnight chore this agent team handles._

## Agent roles
| Agent | Role |
|---|---|
| _TODO_ | _TODO_ |

## How it works
_TODO: architecture. Cover how Omega orchestrates the agents, how changes go to Tirion (`tirion --prompt`), and how SonarQube gates merges._

## Setup
```bash
cp .env.example .env   # fill in tokens
npm install
```

## Run
_TODO: commands for a single run and the nightly schedule._

## Pull-the-plug test
_TODO: how to kill the process mid-run and restart it so it resumes from the last saved step._

## Run logs
Timestamped logs of every run are in [`runs/`](runs/).

## Morning report
_TODO: where and how the summary is delivered._

## AI tools used
- **Tirion** (main coding agent)
- **Omega** (agent runtime)
- Claude Code: project setup and hackathon notes (`hackathon-docs/`), idea selection and the design plan, support files (`config/*.json`, `prompts/fixer-task.md`, `templates/morning-report.md`, `test/fixtures/sonar/` captured from the real SonarQube API, and `scripts/tstep.sh`), and code review. All agent code (`src/`) and its tests are written by Tirion.

## License
MIT. See [LICENSE](LICENSE).
