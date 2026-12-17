# Overview & Timeline

## What it is
**Night Shift: Build AI agents that work while you sleep.** It runs Dec 17–23, 2026, online.

- Aimed at platform engineers, SREs, and developers, but open to everyone.
- The idea: every team has chores nobody wants, like sorting GitHub issues, updating packages, fixing flaky tests, and keeping docs current. Agents could do them overnight. The hard part is **trusting** work an agent did while nobody was watching.
- You build a small team of AI agents that handles one such chore unattended:
  - **Write it with Tirion**, Sonar's coding agent, which checks code with SonarQube.
  - **Run it on Omega**, Future AGI's open-source agent framework. It is built for long runs, crash recovery, and schedules.
  - **Wake up to checked code**, with a SonarQube quality gate passing.

### Example "morning report" (from the site, illustrative)
```
12 issues sorted
3 packages updated
1 flaky test fixed
03:12 process stopped → 03:13 resumed from step 4 of 6
SonarQube quality gate: passed
Needs you: 1 pull request to approve
```

## Organizers & sponsors
- **Organizer:** WeMakeDevs (contact@wemakedevs.org)
- **Sponsor: Sonar.** Makes **Tirion**, a free coding agent (in beta) for desktop and terminal on macOS, Linux, and Windows. It supports 31 model providers and local models through Ollama or LM Studio, and has SonarQube checks built in.
- **Sponsor: Future AGI.** Makes **Omega**, licensed Apache-2.0, for TypeScript and Python. It supports agent teams, survives crashes, and runs on a schedule.

## Timeline (all IST)
| When | What |
|---|---|
| Open now | Registration: solo or teams of up to 4 |
| **Thu Dec 17, 2026, 12:01 AM** | Hacking starts. Repo and SonarQube project may only be created from here on |
| **Wed Dec 23, 2026, 11:59 PM** | Submissions close. Due: repo, SonarQube link, 6-hour run log, demo video, feedback form. Social posts must be up and Omega starred by then |
| Early January 2027 | Winners announced |

A kickoff stream and sponsor workshops are planned, and they will be recorded. Check Discord: https://discord.gg/wemakedevs

Note: the headline says "$5,000 in prizes", but the listed cash prizes add up to $3,500, with physical prizes on top. See [05-prizes.md](05-prizes.md).
