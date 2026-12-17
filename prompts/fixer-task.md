You are fixing exactly ONE SonarQube issue in this repository. You are running unattended, so nobody will answer questions.

## The issue
- Rule: `{{ruleKey}}`: {{ruleName}}
- File: `{{filePath}}`, line {{line}}
- SonarQube message: {{message}}
- Risk tier: {{tier}}

## What the rule means
{{ruleDescription}}

## Constraints
1. Make the **smallest change** that resolves this issue. Don't refactor, reformat, or "improve" anything else.
2. Only edit `{{filePath}}`. If the fix truly needs another file in the same package (for example a Dockerfile and its `.dockerignore`), change at most {{maxFiles}} files in total.
3. Don't add, remove, or upgrade dependencies, and don't edit lockfiles.
4. Don't run git commands. The harness commits for you.
5. Don't use the network. Never open, read, or list the contents of files whose names start with `.env`.
6. Keep the existing behavior. If a correct fix would change behavior in a way a reviewer should know about, still make the fix, and say so in your final message.
7. If the issue can't be fixed safely, make **no changes** and explain why in one sentence.

## Final message
Reply in at most 3 lines:
`FIXED: <one-line summary>` or `SKIPPED: <reason>`, followed by any behavior note.
