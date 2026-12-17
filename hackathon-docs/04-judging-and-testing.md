# Judging, Qualification & Testing

## Qualification gates (you must pass **all** of these)
1. Built with **Tirion**, used as the main coding tool.
2. Repo connected to **SonarQube Cloud**, with the **quality gate passing on `main`**.
3. Agents run on **Omega**, **unattended for at least 6 hours**, with a log.
4. Passes the **pull-the-plug test**.
5. A **demo video of 3 minutes or less** shows all of the above.

## The two tests explained
### 6-hour unattended run
- The agents must run **untouched for at least 6 hours in a row** during the hackathon.
- The log in `runs/` must have **timestamps** that prove it.
- Agents may pause to ask a human a question, but **answering it counts as touching them**. To be safe, design the agents so they never block on input during the run.

### Pull-the-plug test
- Stop the program **mid-job** as if it crashed (kill the process or pull the power).
- Restart it.
- The agents must **continue from the last saved step** and **must not redo finished work**.
- **Show this in the demo video.** For top finalists, **judges run the test themselves**, so it has to work on a fresh clone by following your README.
- Omega references: cookbook `39-crash-safe-workflow` and the doc `how-to/workflows/resume-after-a-crash.md`.

## Judging stages
1. **Stage 1, every submission:** WeMakeDevs checks the basics, meaning the gates above.
2. **Stage 2, shortlist:** WeMakeDevs builds the shortlist.
3. **Stage 3, finalists:** Sonar, Future AGI, and WeMakeDevs score each finalist out of 100.
   - Highest total wins **Best use of both tools**.
   - Sonar picks **Best use of Tirion** based on the Tirion score.
   - Future AGI picks **Best use of Omega** based on the Omega score.

## Scorecard (100 points)
| Points | Criterion | Judged by | What they want |
|---|---|---|---|
| **25** | Tirion + SonarQube use | Sonar | Tirion really built it. SonarQube is used meaningfully, not just switched on |
| **25** | Omega use | Future AGI | **Clear agent roles**, **saved progress with no repeated work after restart**, **long unattended run with a readable log** |
| **20** | How well the tools work together | Sonar + Future AGI | For example, Omega agents read SonarQube results, hand changes to Tirion (`tirion --prompt`), and gate merges on SonarQube |
| **20** | Would a real team leave this running? | WeMakeDevs | Reliability, safety, usefulness, sane defaults, human approval where needed |
| **10** | Demo video | WeMakeDevs | Clear 3-minute-or-shorter story covering the build, the agents working, and pull-the-plug |

**Tie-break:** the higher "work together" score wins.

## Disqualification
- **Faked logs, staged demos, or recycled projects** mean disqualification.
- Code of Conduct violations: https://www.wemakedevs.org/coc
- Using employer code, data, or secrets is not allowed.
