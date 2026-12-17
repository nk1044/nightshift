// Reporter: turns the ledger into templates/morning-report.md. Pure: the numbers come from the ledger only.
import type { RuleTiers } from "./domain/types.ts";
import { renderTemplate } from "./domain/template.ts";
import type { Ledger, LedgerIssue } from "./ledger.ts";

export interface ReportExtras {
  endedAt: string;
  ruleTiers: RuleTiers;
}

const COUNTED_SCOUT_SKIPS: ReadonlySet<string> = new Set(["existing_pr", "over_cap"]);

export function formatDuration(startIso: string, endIso: string): string {
  const ms = Math.max(0, Date.parse(endIso) - Date.parse(startIso));
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  return h > 0 ? `${h}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
}

function prFields(li: LedgerIssue) {
  const { issue } = li.pick;
  return {
    prNumber: li.record.prNumber ?? "?",
    prUrl: li.record.prUrl ?? "",
    issueKey: issue.key,
    ruleKey: issue.rule,
    filePath: issue.filePath,
    line: issue.line ?? "?",
  };
}

function summaryOf(li: LedgerIssue): string {
  const base = li.summary || li.pick.issue.message;
  const note = li.record.note ? ` (${li.record.note})` : "";
  return `${base}${note}`;
}

function failureStep(li: LedgerIssue): string {
  return li.record.failure?.kind ?? "unknown";
}

export function buildReportData(ledger: Ledger, extras: ReportExtras): Record<string, unknown> {
  const all = ledger.queue.map((key) => ledger.issues[key]).filter((x): x is LedgerIssue => x !== undefined);
  const passed = all.filter((li) => li.record.state === "passed");
  const ready = passed.filter((li) => li.pick.tier === "auto");
  const careful = passed.filter((li) => li.pick.tier === "careful");
  const failed = all.filter((li) => li.record.state === "failed");
  const skipped = all.filter((li) => li.record.state === "skipped");
  const unfinished = all.filter((li) => li.record.state !== "failed" && li.record.state !== "skipped" && li.record.state !== "passed");
  const scoutSkips = ledger.scoutSkipped.filter((s) => COUNTED_SCOUT_SKIPS.has(s.reason)).length;

  const needsYou = [
    ...ledger.reportOnly.map((issue) => ({
      ruleKey: issue.rule,
      filePath: issue.filePath || "(project)",
      line: issue.line ?? "?",
      explanation: `${extras.ruleTiers.reportOnly.rules[issue.rule] ?? "never auto-fixed (security or ambiguous)"}. SonarQube says: ${issue.message}`,
    })),
    ...skipped
      .filter((li) => li.record.skip?.reason === "unsafe")
      .map((li) => ({
        ruleKey: li.pick.issue.rule,
        filePath: li.pick.issue.filePath,
        line: li.pick.issue.line ?? "?",
        explanation: `Tirion declined to fix it: ${li.record.skip?.detail ?? "no reason given"}`,
      })),
  ];

  const tldr = [
    `${ledger.queue.length} issue(s) picked: ${ready.length} ready to merge, ${careful.length} need a careful look, ` +
      `${failed.length} failed, ${skipped.length + scoutSkips} skipped.`,
    ledger.resumes.length > 0 ? `The run was interrupted ${ledger.resumes.length} time(s) and resumed without repeating work.` : "",
    unfinished.length > 0 ? `${unfinished.length} issue(s) did not finish (see the run log).` : "",
    ledger.workflowError ? `The workflow stopped early: ${ledger.workflowError}` : "",
    needsYou.length > 0 ? `${needsYou.length} item(s) need a human decision.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    runId: ledger.runId,
    startedAt: ledger.startedAt,
    endedAt: extras.endedAt,
    duration: formatDuration(ledger.startedAt, extras.endedAt),
    targetRepo: ledger.targetRepo,
    tldr,
    picked: ledger.queue.length,
    readyCount: ready.length,
    carefulCount: careful.length,
    failedCount: failed.length,
    skippedCount: skipped.length + scoutSkips,
    resumeCount: ledger.resumes.length,
    ready: ready.map((li) => ({ ...prFields(li), summary: summaryOf(li) })),
    careful: careful.map((li) => ({
      ...prFields(li),
      summary: summaryOf(li),
      carefulReason: extras.ruleTiers.careful[li.pick.issue.rule] ?? "careful-tier rule: a human should read the diff",
    })),
    failed: failed.map((li) => ({
      ...prFields(li),
      failedStep: failureStep(li),
      reason: li.record.failure?.reason ?? "unknown",
    })),
    needsYou,
    resumes: ledger.resumes.map((r) => ({ ...r, issueKey: r.issueKey ?? "(between issues)" })),
    mainGate: ledger.mainGate ?? "not checked",
    tirionCalls: ledger.tirionCalls,
    tirionRetries: ledger.tirionRetries,
    modelRequests: "not reported by Tirion",
  };
}

export function renderMorningReport(template: string, ledger: Ledger, extras: ReportExtras): string {
  return renderTemplate(template, buildReportData(ledger, extras));
}
