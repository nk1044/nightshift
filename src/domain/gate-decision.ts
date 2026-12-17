// Gatekeeper decision. The gate is LOCAL (config/local-gate.json): ESLint before/after the fix.
// It is not SonarQube PR analysis. Pure function over counts of rule hits.
import type { Tier } from "./types.ts";

export const LABEL_READY = "night-crew:ready";
export const LABEL_CAREFUL = "night-crew:careful-review";
export const LABEL_GATE_FAILED = "night-crew:gate-failed";

/** ESLint rule id → number of hits across the changed files. Missing ids mean 0. */
export type RuleCounts = Readonly<Record<string, number>>;

export interface GateInput {
  tier: Tier;
  ruleKey: string;
  /** ESLint rules that stand in for `ruleKey` (config/local-gate.json ruleMap). Empty: no local equivalent. */
  mappedRules: readonly string[];
  before: RuleCounts;
  after: RuleCounts;
}

export interface GateDecision {
  passed: boolean;
  /** "local": ESLint confirmed the issue is gone. "on_merge": no local equivalent, SonarQube confirms after merge. */
  confirmation: "local" | "on_merge";
  /** Labels to add to the PR. auto+pass → ready. careful+pass → careful-review ONLY, never ready. */
  labels: string[];
  reasons: string[];
}

function sum(counts: RuleCounts, rules: readonly string[]): number {
  return rules.reduce((total, rule) => total + (counts[rule] ?? 0), 0);
}

export function decideGate(input: GateInput): GateDecision {
  const { tier, mappedRules, before, after } = input;
  const reasons: string[] = [];

  if (mappedRules.length > 0) {
    const targetBefore = sum(before, mappedRules);
    const targetAfter = sum(after, mappedRules);
    if (targetBefore === 0) {
      reasons.push(
        `local ESLint did not reproduce ${input.ruleKey} before the fix (${mappedRules.join(", ")}), so the fix cannot be confirmed`,
      );
    } else if (targetAfter >= targetBefore) {
      reasons.push(`${input.ruleKey} still fires after the fix (${targetBefore} before, ${targetAfter} after)`);
    }
  }

  // No mapped rule, and no sonarjs/* rule, may fire more often than before.
  for (const rule of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const b = before[rule] ?? 0;
    const a = after[rule] ?? 0;
    if (a > b) reasons.push(`${rule} fires more often after the fix (${b} before, ${a} after)`);
  }

  const passed = reasons.length === 0;
  const confirmation = mappedRules.length > 0 ? "local" : "on_merge";
  let labels: string[];
  if (passed) labels = [tier === "auto" ? LABEL_READY : LABEL_CAREFUL];
  else if (tier === "auto") labels = [LABEL_GATE_FAILED];
  else labels = [LABEL_GATE_FAILED, LABEL_CAREFUL];
  if (passed && confirmation === "on_merge") {
    reasons.push("no local equivalent for this rule: will be confirmed by SonarQube on merge");
  }
  return { passed, confirmation, labels, reasons };
}
