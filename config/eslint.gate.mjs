// ESLint config for the LOCAL GATE (see config/local-gate.json). Used with:
//   eslint --no-config-lookup -c <night-crew>/config/eslint.gate.mjs --format json --stdin --stdin-filename <file>
// It is deliberately independent of the target repo's own ESLint setup.
import { readFileSync } from "node:fs";
import tseslint from "typescript-eslint";
import sonarjs from "eslint-plugin-sonarjs";
import jsxA11y from "eslint-plugin-jsx-a11y";

const gate = JSON.parse(readFileSync(new URL("./local-gate.json", import.meta.url), "utf8"));
const mapped = [...new Set(Object.values(gate.ruleMap).flat())];

const FILES = ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"];

// Every sonarjs 'recommended' rule counts toward the "no new issues" check; mapped rules are forced on.
const rules = { ...(sonarjs.configs?.recommended?.rules ?? {}) };
for (const id of mapped) rules[id] = "error";

const jsx = { ecmaFeatures: { jsx: true } };

export default [
  {
    files: ["**/*.{js,jsx,mjs,cjs}"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", parserOptions: jsx },
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: { parser: tseslint.parser, ecmaVersion: "latest", sourceType: "module", parserOptions: jsx },
  },
  {
    files: FILES,
    plugins: { sonarjs, "jsx-a11y": jsxA11y },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules,
  },
];
