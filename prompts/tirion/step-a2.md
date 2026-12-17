Read docs/PROGRESS.md. Dependencies are now installed. `npm test` passes (123 tests). `npm run lint` fails with 18 errors from eslint-plugin-sonarjs: cognitive complexity, nested template literals, nested ternaries, super-linear regexes, and clear-text protocols in test data. These are the same rules SonarQube Cloud will apply to this repo's main branch, so fix them all to keep the quality gate green:
- Run `npm run lint` to see the full list.
- Fix each one properly: split complex functions, replace nested ternaries with if/else, rewrite backtracking regexes without nested quantifiers, and use https/sftp URLs in test data, or a suppression with a comment only if the insecure URL is the thing being tested.
- Don't weaken eslint.config.js and don't disable rules globally.
- After that, `npm run lint` and `npm test` must both pass. Update docs/PROGRESS.md (mark Step A complete).
Never read files whose names start with `.env`.
