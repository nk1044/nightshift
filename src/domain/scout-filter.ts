// Scout: a deterministic filter and ordering of SonarQube issues. No model, no I/O.
import { matchesAnyGlob } from "./glob.ts";
import { issueKeyFromBranch } from "./naming.ts";
import type { RuleClass, RuleTiers, SonarIssue, Tier } from "./types.ts";

export type ScoutSkipReason = "duplicate" | "not_open" | "no_file" | "skip_path" | "existing_pr" | "over_cap";

export interface ScoutPick {
  issue: SonarIssue;
  tier: Tier;
}

export interface ScoutResult {
  /** Issues to fix, in order: auto before careful, then by effort, capped. */
  queue: ScoutPick[];
  /** Listed under "Needs you" in the morning report. Never auto-fixed. */
  reportOnly: SonarIssue[];
  skipped: { issue: SonarIssue; reason: ScoutSkipReason }[];
}

export interface ScoutInput {
  issues: readonly SonarIssue[];
  tiers: RuleTiers;
  /** Head branch names of open PRs on the target repo. Only `night-crew/<key>` ones matter. */
  openPrBranches: readonly string[];
  maxFixes: number;
}

const OPEN_STATUSES: ReadonlySet<string> = new Set(["OPEN", "CONFIRMED", "REOPENED"]);
const UNKNOWN_EFFORT = Number.MAX_SAFE_INTEGER;

/** Anything not listed in the tiers is report-only. Report-only entries win over tier entries. */
export function classifyRule(ruleKey: string, tiers: RuleTiers): RuleClass {
  if (Object.hasOwn(tiers.reportOnly.rules, ruleKey)) return "report-only";
  if (tiers.reportOnly.patterns.some((p) => matchesRulePattern(ruleKey, p))) return "report-only";
  if (Object.hasOwn(tiers.auto, ruleKey)) return "auto";
  if (Object.hasOwn(tiers.careful, ruleKey)) return "careful";
  return "report-only";
}

function matchesRulePattern(ruleKey: string, pattern: string): boolean {
  if (pattern.endsWith("*")) return ruleKey.startsWith(pattern.slice(0, -1));
  return ruleKey === pattern;
}

const MINUTES_PER_UNIT: Record<string, number> = { d: 480, h: 60, min: 1 };

/** SonarQube effort strings such as "5min", "1h", "1h30min", "2d" (a day is 8 hours) → minutes. */
export function parseEffortMinutes(effort: string | undefined): number {
  if (!effort) return UNKNOWN_EFFORT;
  let total = 0;
  let matched = false;
  for (const m of effort.matchAll(/(\d{1,9}) ?(d|h|min)/g)) {
    matched = true;
    total += Number(m[1]) * MINUTES_PER_UNIT[m[2] ?? "min"]!;
  }
  return matched ? total : UNKNOWN_EFFORT;
}

function compareCandidates(a: ScoutPick, b: ScoutPick): number {
  if (a.tier !== b.tier) return a.tier === "auto" ? -1 : 1;
  if (a.issue.effortMinutes !== b.issue.effortMinutes) return a.issue.effortMinutes < b.issue.effortMinutes ? -1 : 1;
  // Stable, deterministic tie-break so the queue is identical across restarts.
  const byPath = a.issue.filePath.localeCompare(b.issue.filePath);
  if (byPath !== 0) return byPath;
  const byLine = (a.issue.line ?? 0) - (b.issue.line ?? 0);
  if (byLine !== 0) return byLine;
  return a.issue.key.localeCompare(b.issue.key);
}

function placeIssue(
  issue: SonarIssue,
  tiers: ScoutInput["tiers"],
  prIssueKeys: ReadonlySet<string>,
  out: { candidates: ScoutPick[]; reportOnly: SonarIssue[]; skipped: ScoutResult["skipped"] },
): void {
  const cls = classifyRule(issue.rule, tiers);
  if (cls === "report-only") out.reportOnly.push(issue);
  else if (prIssueKeys.has(issue.key)) out.skipped.push({ issue, reason: "existing_pr" });
  else out.candidates.push({ issue, tier: cls });
}

export function scout(input: ScoutInput): ScoutResult {
  const { tiers, maxFixes } = input;
  if (!Number.isInteger(maxFixes) || maxFixes < 0) {
    throw new RangeError(`maxFixes must be a non-negative integer, got ${maxFixes}`);
  }
  const prIssueKeys = new Set<string>();
  for (const branch of input.openPrBranches) {
    const key = issueKeyFromBranch(branch);
    if (key) prIssueKeys.add(key);
  }

  const seen = new Set<string>();
  const candidates: ScoutPick[] = [];
  const reportOnly: SonarIssue[] = [];
  const skipped: ScoutResult["skipped"] = [];

  for (const issue of input.issues) {
    if (seen.has(issue.key)) {
      skipped.push({ issue, reason: "duplicate" });
      continue;
    }
    seen.add(issue.key);
    if (!OPEN_STATUSES.has(issue.status)) {
      skipped.push({ issue, reason: "not_open" });
    } else if (issue.filePath === "") {
      skipped.push({ issue, reason: "no_file" });
    } else if (matchesAnyGlob(issue.filePath, tiers.skipPathPatterns)) {
      skipped.push({ issue, reason: "skip_path" });
    } else {
      placeIssue(issue, tiers, prIssueKeys, { candidates, reportOnly, skipped });
    }
  }

  candidates.sort(compareCandidates);
  for (const over of candidates.slice(maxFixes)) skipped.push({ issue: over.issue, reason: "over_cap" });
  return { queue: candidates.slice(0, maxFixes), reportOnly, skipped };
}
