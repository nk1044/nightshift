// Lint config for Night Crew's own code. The LOCAL GATE uses a different config: config/eslint.gate.mjs.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import sonarjs from "eslint-plugin-sonarjs";

export default [
  {
    ignores: [
      "node_modules/**",
      "runs/**",
      "workspace/**",
      "reference/**",
      "tools/**",
      "coverage/**",
      ".omega/**",
      "config/eslint.gate.mjs",
      "test/fixtures/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  sonarjs.configs.recommended,
];
