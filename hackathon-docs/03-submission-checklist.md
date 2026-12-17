# Submission Checklist

**Deadline: Wed Dec 23, 2026, 11:59 PM IST.**
**Where:** on your team's **WeMakeDevs project page** (sign in at wemakedevs.org → Night Shift). The site gives no separate form URL.

## Required (missing any of these means you don't qualify)
- [ ] **1. Public GitHub repo**
  - Created **during** the hackathon, on or after Dec 17, 12:01 AM IST. Planning beforehand is fine.
  - Has an **open-source license** (for example MIT or Apache-2.0).
  - Has a **README** that explains what the agents do and how to run them.
  - The README **lists any AI tools other than Tirion** that you used. Tirion must be the main tool.
  - **No committed secrets.** Use `.env` locally and commit only `.env.example`.
- [ ] **2. SonarQube Cloud project link**
  - Repo connected to SonarQube Cloud, which is free for public projects.
  - The **quality gate passes on `main`**.
  - The SonarQube project is also created during the hackathon.
- [ ] **3. Run log of at least 6 hours unattended work**
  - Lives in the **`runs/` folder** in the repo.
  - Shows the agents running **untouched for at least 6 hours in a row**, with **timestamps**.
  - The run must happen during the hackathon. Answering an agent's question counts as touching it.
- [ ] **4. Demo video, 3 minutes or less**, showing:
  - Tirion building the project with SonarQube checks
  - The agents at work
  - The **pull-the-plug test**: kill the process mid-job, restart, and it resumes from the last saved step without redoing finished work
- [ ] **5. Feedback form** on Tirion and Omega. It is short and linked from the project page.
- [ ] **Every team member registered** with a WeMakeDevs account.

## Optional (for bonus prizes)
- [ ] **Star https://github.com/future-agi/omega** before the deadline. This enters you in the Apple HomeView draw.
- [ ] **X and LinkedIn posts**, published before the deadline, that:
  - say the project is for the **Night Shift hackathon**
  - tag **@SonarSource, @FutureAGI_, @WeMakeDevs** on X, and the Sonar, Future AGI, and WeMakeDevs company pages on LinkedIn
  - are added as links on the project page
- [ ] A polished **Morning Report**, such as a Slack or Discord message, email digest, dashboard, voice note, or comic strip. It is judged for a separate bonus.

## PR, branch, and fork rules
- **The hackathon has no PR, branch, or fork rules for submissions.** You don't open a PR anywhere to submit. You put links on the WeMakeDevs project page.
- "PRs" on the site mean the **pull requests your agents open** on the target codebase. For the "Best" tier, **nothing merges until SonarQube passes**.
- The target codebase can be your own repo, a **fork of an open-source project**, or a sample project. It cannot be employer code.
- The Omega repo's CONTRIBUTING.md (pnpm verify, gitleaks, PR template) applies only if you contribute to Omega itself. It does **not** apply to your submission.
  - Optional: you can share your project in Omega's GitHub Show-and-tell discussions, or tag your repo with the topic `built-with-omega`.

## Suggested repo layout
```
README.md           # what the agents do, how to run, other AI tools used
LICENSE             # open-source
.env.example        # no real secrets
runs/               # timestamped run logs, including the 6h+ unattended run
src/ ...            # Omega agent team
sonar-project.properties / CI workflow for SonarQube Cloud
```

## Final-day sanity checks
- [ ] Repo is public, and `git log` shows nothing committed before Dec 17
- [ ] SonarQube gate shows **Passed** on `main`
- [ ] `runs/` contains a log with a continuous span of at least 6 hours and visible timestamps
- [ ] The log shows a crash and resume, matching the demo
- [ ] Video is 3:00 or shorter and publicly viewable
- [ ] Ran a secret scan, such as `gitleaks detect`, on the full history
- [ ] All links are on the WeMakeDevs project page and the feedback form is submitted
