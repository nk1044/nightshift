# 🌙 Night Crew: Morning Report

**Run** `{{runId}}` · {{startedAt}} → {{endedAt}} ({{duration}}) · target `{{targetRepo}}`

## TL;DR
{{tldr}}

| | Count |
|---|---|
| Issues picked by Scout | {{picked}} |
| ✅ Fixed, gate passed, ready to merge | {{readyCount}} |
| 🟡 Fixed, gate passed, careful review needed | {{carefulCount}} |
| ❌ Failed (Tirion, verification or gate) | {{failedCount}} |
| ⏭️ Skipped (quota, already had a PR, unsafe) | {{skippedCount}} |
| 🔁 Crashes recovered | {{resumeCount}} |

## ✅ Ready to merge
{{#ready}}
- [#{{prNumber}}]({{prUrl}}) `{{ruleKey}}` in `{{filePath}}:{{line}}`: {{summary}}
{{/ready}}

## 🟡 Needs a careful look
{{#careful}}
- [#{{prNumber}}]({{prUrl}}) `{{ruleKey}}` in `{{filePath}}:{{line}}`: {{summary}}. **Why careful:** {{carefulReason}}
{{/careful}}

## ❌ What failed, and why
{{#failed}}
- `{{issueKey}}` `{{ruleKey}}` in `{{filePath}}`: **{{failedStep}}**: {{reason}}
{{/failed}}

## 🙋 Needs you
{{#needsYou}}
- `{{ruleKey}}` in `{{filePath}}:{{line}}`: {{explanation}}
{{/needsYou}}

## 🔁 Crash and resume events
{{#resumes}}
- {{at}}: process stopped during `{{state}}` of `{{issueKey}}`, resumed from step {{step}}/{{total}}, no work repeated.
{{/resumes}}

## Gates
- Target `main` quality gate: **{{mainGate}}**
- Tirion calls: {{tirionCalls}} ({{tirionRetries}} retried) · model requests used: {{modelRequests}}

<sub>Logs: `runs/{{runId}}/run.log` · Night Crew never merges anything. You do.</sub>
