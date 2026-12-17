// Local pre-merge gate (config/local-gate.json): ESLint with eslint-plugin-sonarjs and
// eslint-plugin-jsx-a11y, run on the changed files BEFORE and AFTER the fix, using our own config
// (config/eslint.gate.mjs). Not SonarQube PR analysis: the Free plan does not analyze PRs.
//
// ESLint runs with its cwd in the workspace clone and reads each file from stdin (`--stdin-filename`),
// so the "before" content (git show <base>:<file>) and the "after" content are linted the same way.
import { posix } from "node:path";
import type { LocalGateConfig } from "../config.ts";
import { type GateDecision, type RuleCounts, decideGate } from "../domain/gate-decision.ts";
import type { Tier } from "../domain/types.ts";
import type { Exec } from "./exec.ts";

export const PARSE_ERROR_RULE = "(parse-error)";
const LINTABLE = /\.(?:jsx?|mjs|cjs|tsx?|mts|cts)$/i;

export class LocalGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalGateError";
  }
}

export interface LocalGateOptions {
  exec: Exec;
  config: LocalGateConfig;
  /** Night Crew repo root: holds config/eslint.gate.mjs and node_modules/.bin/eslint. */
  gateRoot: string;
  /** Absolute path of the workspace clone (ESLint's cwd). */
  repoDir: string;
  /** Content of a file at a git ref, or null if it does not exist there (GitClient.show). */
  showAtRef: (ref: string, path: string) => Promise<string | null>;
  /** Content of a file in the working tree, or null if it does not exist (deleted). */
  readWorking: (path: string) => Promise<string | null>;
  timeoutMs?: number;
}

export interface LocalGateEvaluation {
  decision: GateDecision;
  before: RuleCounts;
  after: RuleCounts;
  filesAnalyzed: string[];
}

export function isLintable(path: string): boolean {
  return LINTABLE.test(path);
}

/** Rules that count toward the gate: everything in ruleMap, every sonarjs/* rule, and parse errors. */
export function relevantRuleIds(config: LocalGateConfig): (id: string) => boolean {
  const mapped = new Set(Object.values(config.ruleMap).flat());
  return (id) => mapped.has(id) || id.startsWith("sonarjs/") || id === PARSE_ERROR_RULE;
}

/** Counts rule hits in ESLint's `--format json` output. Fatal parse errors count as PARSE_ERROR_RULE. */
export function countRuleHits(eslintJson: string, isRelevant: (id: string) => boolean): Record<string, number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(eslintJson);
  } catch {
    throw new LocalGateError(`ESLint did not produce JSON: ${eslintJson.slice(0, 200)}`);
  }
  if (!Array.isArray(parsed)) throw new LocalGateError("ESLint JSON output is not an array");
  const counts: Record<string, number> = {};
  for (const file of parsed as { messages?: { ruleId?: string | null; fatal?: boolean }[] }[]) {
    for (const msg of file.messages ?? []) {
      const id = msg.ruleId ?? (msg.fatal ? PARSE_ERROR_RULE : null);
      if (id !== null && isRelevant(id)) counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  return counts;
}

function addCounts(into: Record<string, number>, from: Record<string, number>): void {
  for (const [rule, n] of Object.entries(from)) into[rule] = (into[rule] ?? 0) + n;
}

export function createLocalGate(options: LocalGateOptions) {
  const { exec, config, gateRoot, repoDir } = options;
  const isRelevant = relevantRuleIds(config);
  const eslintBin = posix.join(gateRoot, "node_modules", ".bin", "eslint");
  const gateConfig = posix.join(gateRoot, "config", "eslint.gate.mjs");

  async function lint(file: string, content: string): Promise<Record<string, number>> {
    const result = await exec(
      eslintBin,
      ["--no-config-lookup", "-c", gateConfig, "--format", "json", "--stdin", "--stdin-filename", file],
      { cwd: repoDir, input: content, timeoutMs: options.timeoutMs ?? 120_000 },
    );
    // ESLint exits 0 (clean) or 1 (rule violations). Anything else is a tooling failure.
    if (result.code !== 0 && result.code !== 1) {
      throw new LocalGateError(`ESLint failed on ${file} (exit ${result.code}): ${(result.stderr || result.stdout).trim().slice(-300)}`);
    }
    return countRuleHits(result.stdout, isRelevant);
  }

  /**
   * Compares ESLint hits before (`baseRef`) and after (working tree) on the changed files and decides.
   * A file that is new has no "before"; a deleted file has no "after".
   */
  async function evaluate(args: { baseRef: string; files: readonly string[]; ruleKey: string; tier: Tier }): Promise<LocalGateEvaluation> {
    const before: Record<string, number> = {};
    const after: Record<string, number> = {};
    const filesAnalyzed: string[] = [];
    for (const file of args.files.filter(isLintable)) {
      filesAnalyzed.push(file);
      const original = await options.showAtRef(args.baseRef, file);
      if (original !== null) addCounts(before, await lint(file, original));
      const current = await options.readWorking(file);
      if (current !== null) addCounts(after, await lint(file, current));
    }
    const decision = decideGate({
      tier: args.tier,
      ruleKey: args.ruleKey,
      mappedRules: config.ruleMap[args.ruleKey] ?? [],
      before,
      after,
    });
    return { decision, before, after, filesAnalyzed };
  }

  return { evaluate, lint };
}

export type LocalGate = ReturnType<typeof createLocalGate>;
