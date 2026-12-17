// The Night Crew agents as the steps of ONE Omega workflow:
//   scout → per issue slot [fix → verify → commit → push → open_pr → gate] → report
//
// Roles (each log line names its agent):
//   Scout       deterministic filter over SonarQube issues (no model)
//   Fixer       Tirion headless makes the change; verify + commit            (Tirion is the only model user)
//   Gatekeeper  push, open the PR, local SonarJS gate, labels                (no model)
//   Reporter    morning report from the ledger
//
// The graph is static: it has `slots` per-issue lanes (MAX_FIXES_PER_NIGHT) and a lane without an issue
// does nothing. A fixed graph keeps Omega's graph fingerprint stable, so a checkpoint from before a crash
// still matches after the restart.
//
// Crash safety: Omega re-runs the step that was in flight when the process died. So every handler
// (1) looks at the ledger, (2) probes the real world (git log, ls-remote, gh pr list) and
// (3) saves the ledger after each transition. A finished side effect is never repeated.
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, defineWorkflow, inputStep, outputStep, tool, toolStep } from "@future-agi/omega-core";
import type { AgentWorkflowStreamEvent, ToolDefinition } from "@future-agi/omega-core";
import { posix } from "node:path";
import type { GitClient } from "./adapters/git.ts";
import type { GitHubClient } from "./adapters/github.ts";
import type { LocalGate } from "./adapters/local-gate.ts";
import type { SonarClient } from "./adapters/sonar.ts";
import { type TirionResult, type TirionRunOptions, parseFinalMessage } from "./adapters/tirion.ts";
import type { Verifier } from "./adapters/verify.ts";
import type { AppConfig } from "./config.ts";
import { LABEL_CAREFUL, LABEL_GATE_FAILED, LABEL_READY } from "./domain/gate-decision.ts";
import { branchForIssue, commitMarker } from "./domain/naming.ts";
import { scout } from "./domain/scout-filter.ts";
import { type IssueEvent, applyEvent, isTerminal, newIssueRecord } from "./domain/state-machine.ts";
import type { FailureKind } from "./domain/state-machine.ts";
import { renderTemplate } from "./domain/template.ts";
import { buildCommitMessage } from "./adapters/git.ts";
import type { LedgerIssue, LedgerStore } from "./ledger.ts";
import type { AgentName, Outcome, RunLogger } from "./run-log.ts";

export type StepResult = { ok: boolean; note: string };

export interface CrewDeps {
  config: AppConfig;
  ledger: LedgerStore;
  logger: RunLogger;
  sonar: Pick<SonarClient, "searchIssues" | "getRule" | "getQualityGate">;
  github: Pick<
    GitHubClient,
    "listNightCrewPrs" | "findOpenPrForBranch" | "createPr" | "ensureLabels" | "addLabels" | "comment" | "markDraft" | "getDefaultBranch"
  >;
  git: Pick<
    GitClient,
    | "fetchOrigin"
    | "checkoutBranch"
    | "findIssueCommit"
    | "changedFiles"
    | "filesChangedSince"
    | "commitPaths"
    | "push"
    | "remoteBranchSha"
    | "discardChanges"
  >;
  verifier: Pick<Verifier, "verify">;
  gate: Pick<LocalGate, "evaluate">;
  /** Runs Tirion headless. The caller binds exec, timeouts, request budget and provider profile. */
  runTirion: (o: Pick<TirionRunOptions, "promptFile" | "cwd" | "resultFile" | "onRetry">) => Promise<TirionResult>;
  /** The fixer prompt template (prompts/fixer-task.md). */
  promptTemplate: string;
  /** Writes a text file, creating its folder. */
  writeText: (path: string, text: string) => void;
  /** Where prompts and Tirion result files go (absolute). */
  promptDir: string;
  /** The workspace clone (absolute): Tirion's --cd. */
  workspaceDir: string;
  /** Renders and writes the morning report from the current ledger. */
  writeReport: () => void;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  /** Wait before the next Tirion call after a provider drop. */
  providerCooldownMs: number;
  /** Pause between attempts of a flaky push / gh call / Sonar read. */
  retryDelayMs: number;
}

const MAX_RULE_TEXT = 6000;
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/;
const DOT_ENV = /(?:^|\/)\.env(?:\.|$)/;

const LABEL_SPECS = [
  { name: LABEL_READY, color: "0e8a16", description: "Night Crew: fixed, local SonarJS gate passed, ready for you to merge" },
  { name: LABEL_CAREFUL, color: "fbca04", description: "Night Crew: fixed and gate passed, but a human should read the diff" },
  { name: LABEL_GATE_FAILED, color: "d73a4a", description: "Night Crew: the local SonarJS gate did not pass" },
];

/** Why a fix's changed files must not be committed, or null when they are fine. */
export function diffGuardViolation(files: readonly string[], maxFiles: number): string | null {
  if (files.length > maxFiles) return `${files.length} files changed, the limit is ${maxFiles}: ${files.join(", ")}`;
  const lock = files.find((f) => LOCKFILE.test(f));
  if (lock) return `a lockfile was changed (${lock})`;
  const env = files.find((f) => DOT_ENV.test(f));
  if (env) return `a .env file was changed (${env})`;
  return null;
}

export function buildPrBody(li: LedgerIssue, ruleName: string): string {
  const { issue } = li.pick;
  const lineNote = issue.line ? ", line " + issue.line : "";
  return [
    `Night Crew fixed one SonarQube issue.`,
    "",
    `- **Rule:** \`${issue.rule}\`: ${ruleName}`,
    `- **File:** \`${issue.filePath}\`${lineNote}`,
    `- **SonarQube issue:** \`${issue.key}\` (${issue.message})`,
    `- **Tier:** ${li.pick.tier}`,
    li.summary ? `- **Fixer's summary:** ${li.summary}` : "",
    li.verify ? `- **Verification:** ${li.verify.status}: ${li.verify.reason}` : "",
    "",
    "Night Crew never merges. The local SonarJS gate result follows as a comment; SonarQube on `main` is the final check after you merge.",
    "",
    `<!-- night-crew:issue=${issue.key} -->`,
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");
}

export function createCrew(deps: CrewDeps) {
  const { ledger, git, github } = deps;

  function log(agent: AgentName, step: string, outcome: Outcome, message: string, issueKey?: string): void {
    deps.logger.log({ agent, step, outcome, message, ...(issueKey ? { issueKey } : {}) });
  }

  function issueAt(slot: number): LedgerIssue | null {
    const key = ledger.get().queue[slot];
    return key === undefined ? null : (ledger.get().issues[key] ?? null);
  }

  /** Applies a state-machine event, saves the ledger, and logs `from → to`. */
  function transition(li: LedgerIssue, event: IssueEvent, agent: AgentName, step: string, message = ""): void {
    const from = li.record.state;
    ledger.update(() => {
      li.record = applyEvent(li.record, event);
    });
    let outcome: Outcome = "ok";
    if (event.type === "fail" || event.type === "gate_failed") outcome = "error";
    else if (event.type === "skip") outcome = "warn";
    const suffix = message ? ": " + message : "";
    log(agent, step, outcome, `${from} → ${li.record.state}${suffix}`, li.pick.issue.key);
  }

  function baseRef(): string {
    const base = ledger.get().baseBranch;
    if (!base) throw new Error("scout has not recorded the base branch yet");
    return `origin/${base}`;
  }

  async function retrying<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (attempt >= attempts) throw err;
        await deps.sleep(deps.retryDelayMs * attempt);
      }
    }
  }

  /** Runs one slot's step. An unexpected error fails THAT issue (never the whole night) and is logged. */
  async function guarded(
    slot: number,
    agent: AgentName,
    step: string,
    failKind: FailureKind,
    body: (li: LedgerIssue) => Promise<string>,
  ): Promise<StepResult> {
    const li = issueAt(slot);
    if (!li) return { ok: true, note: "empty slot" };
    const key = li.pick.issue.key;
    if (isTerminal(li.record.state)) return { ok: true, note: `already ${li.record.state}` };
    try {
      const note = await body(li);
      return { ok: true, note };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      log(agent, step, "error", `unexpected error: ${reason}`, key);
      if (step === "fix" || step === "verify") await git.discardChanges().catch(() => undefined);
      if (!isTerminal(li.record.state)) transition(li, { type: "fail", kind: failKind, reason }, agent, step);
      return { ok: false, note: reason };
    }
  }

  // ---- Scout ------------------------------------------------------------------------------

  async function scoutStep(): Promise<StepResult> {
    if (ledger.get().scouted) return { ok: true, note: "already scouted" };
    log("Scout", "scout", "info", "reading open SonarQube issues and open Night Crew PRs");
    const base = await retrying(() => github.getDefaultBranch());
    await retrying(() => git.fetchOrigin());
    const issues = await deps.sonar.searchIssues();
    const openPrs = await retrying(() => github.listNightCrewPrs("open"));
    const result = scout({
      issues,
      tiers: deps.config.ruleTiers,
      openPrBranches: openPrs.map((p) => p.headRefName),
      maxFixes: ledger.get().slots,
    });
    ledger.update((l) => {
      l.baseBranch = base;
      l.queue = result.queue.map((p) => p.issue.key);
      for (const pick of result.queue) {
        l.issues[pick.issue.key] = { pick, record: newIssueRecord(pick.issue.key), branch: branchForIssue(pick.issue.key) };
      }
      l.reportOnly = result.reportOnly;
      l.scoutSkipped = result.skipped.map((s) => ({ issueKey: s.issue.key, ruleKey: s.issue.rule, reason: s.reason }));
      l.scouted = true;
    });
    log(
      "Scout",
      "scout",
      "ok",
      `${issues.length} open issues: queued ${result.queue.length}, report-only ${result.reportOnly.length}, skipped ${result.skipped.length}; base branch ${base}`,
    );
    for (const pick of result.queue) {
      const i = pick.issue;
      log("Scout", "queue", "info", `${pick.tier} ${i.rule} ${i.filePath}:${i.line ?? "?"} (${i.effort ?? "?"})`, i.key);
    }
    return { ok: true, note: `queued ${result.queue.length}` };
  }

  // ---- Fixer ------------------------------------------------------------------------------

  async function ruleTextFor(li: LedgerIssue): Promise<{ name: string; description: string }> {
    const ruleKey = li.pick.issue.rule;
    try {
      const rule = await retrying(() => deps.sonar.getRule(ruleKey));
      return { name: rule.name, description: rule.description.slice(0, MAX_RULE_TEXT) };
    } catch (err) {
      log("Fixer", "fix", "warn", `cannot read the description of ${ruleKey}: ${err instanceof Error ? err.message : String(err)}`, li.pick.issue.key);
      const tiers = deps.config.ruleTiers;
      return { name: tiers.auto[ruleKey] ?? tiers.careful[ruleKey] ?? ruleKey, description: "(the rule description could not be loaded)" };
    }
  }

  function renderPrompt(li: LedgerIssue, rule: { name: string; description: string }): string {
    const { issue } = li.pick;
    return renderTemplate(deps.promptTemplate, {
      ruleKey: issue.rule,
      ruleName: rule.name,
      filePath: issue.filePath,
      line: issue.line ?? "unknown",
      message: issue.message,
      tier: li.pick.tier,
      ruleDescription: rule.description,
      maxFiles: deps.config.env.maxFilesPerFix,
    });
  }

  async function coolDownAfterProviderDrop(): Promise<void> {
    const at = ledger.get().providerDropAt;
    if (!at) return;
    const waitMs = Math.min(deps.providerCooldownMs, Math.max(0, Date.parse(at) + deps.providerCooldownMs - deps.now().getTime()));
    if (waitMs > 0) {
      log("Fixer", "fix", "warn", `Tirion's provider dropped on the last issue; waiting ${Math.round(waitMs / 1000)}s before trying again`);
      await deps.sleep(waitMs);
    }
    ledger.update((l) => {
      delete l.providerDropAt;
    });
  }

  async function handleTirionResult(li: LedgerIssue, result: TirionResult): Promise<string> {
    const key = li.pick.issue.key;
    ledger.update((l) => {
      l.tirionCalls += result.attempts;
      l.tirionRetries += Math.max(0, result.attempts - 1);
      li.tirion = { status: result.status, attempts: result.attempts, detail: result.detail };
      if (result.status === "provider_unavailable") l.providerDropAt = deps.now().toISOString();
    });
    if (result.status !== "done") {
      await git.discardChanges();
      if (result.status === "provider_unavailable") {
        // Never counted as a failed fix: the issue stays eligible and tomorrow's Scout picks it up again.
        transition(li, { type: "skip", reason: "provider_unavailable", detail: result.detail }, "Fixer", "fix", result.detail);
      } else {
        const kind: FailureKind = result.status === "timeout" ? "timeout" : "tirion";
        transition(li, { type: "fail", kind, reason: result.detail }, "Fixer", "fix");
      }
      return result.status;
    }
    const final = parseFinalMessage(result.finalText);
    if (final.kind === "skipped") {
      await git.discardChanges();
      transition(li, { type: "skip", reason: "unsafe", detail: final.summary }, "Fixer", "fix", final.summary);
      return "Tirion declined";
    }
    if ((await git.changedFiles()).length === 0) {
      transition(li, { type: "skip", reason: "no_change", detail: final.summary || "Tirion made no changes" }, "Fixer", "fix", "Tirion made no changes");
      return "no changes";
    }
    ledger.update(() => {
      li.tirionDone = true;
      li.summary = final.kind === "fixed" ? final.summary : "";
    });
    log("Fixer", "fix", "ok", `Tirion finished after ${result.attempts} attempt(s): ${final.summary || "(no summary)"}`, key);
    return "tirion done";
  }

  async function fix(slot: number): Promise<StepResult> {
    return guarded(slot, "Fixer", "fix", "git", async (li) => {
      const key = li.pick.issue.key;
      const state = li.record.state;
      if (state !== "queued" && state !== "fixing") return `already ${state}`;
      if (li.tirionDone) return "Tirion already ran for this issue";

      // Already done? A harness commit for this issue on its branch means verify and commit finished before the crash.
      const existing = await git.findIssueCommit({ branch: li.branch, baseRef: baseRef(), issueKey: key });
      if (existing) {
        if (state === "queued") transition(li, { type: "start_fix" }, "Fixer", "fix");
        ledger.update(() => {
          li.tirionDone = true;
          li.verify = { status: "skipped", reason: "the fix commit already existed after a restart" };
        });
        transition(li, { type: "fix_committed", sha: existing }, "Fixer", "fix", `found ${commitMarker(key)} commit ${existing.slice(0, 8)}, not asking Tirion again`);
        return "commit already exists";
      }

      await coolDownAfterProviderDrop();
      await git.discardChanges(); // leftovers of an interrupted earlier attempt
      await git.checkoutBranch(li.branch, baseRef());
      if (state === "queued") transition(li, { type: "start_fix" }, "Fixer", "fix", `branch ${li.branch}`);

      const rule = await ruleTextFor(li);
      ledger.update(() => {
        li.ruleName = rule.name;
      });
      const promptFile = posix.join(deps.promptDir, `${key}.md`);
      const resultFile = posix.join(deps.promptDir, `${key}.result.json`);
      deps.writeText(promptFile, renderPrompt(li, rule));
      log("Fixer", "fix", "info", `calling Tirion for ${li.pick.issue.rule} in ${li.pick.issue.filePath}`, key);
      const result = await deps.runTirion({
        promptFile,
        cwd: deps.workspaceDir,
        resultFile,
        onRetry: async (info) => {
          log("Fixer", "fix", "warn", `Tirion provider drop (${info.reason}); retry ${info.attempt} in ${Math.round(info.delayMs / 1000)}s in a fresh session`, key);
          await git.discardChanges();
        },
      });
      return handleTirionResult(li, result);
    });
  }

  async function verify(slot: number): Promise<StepResult> {
    return guarded(slot, "Fixer", "verify", "verify", async (li) => {
      const key = li.pick.issue.key;
      if (li.record.state !== "fixing" || !li.tirionDone) return `nothing to verify (state ${li.record.state})`;
      if (li.verify) return "already verified";
      const files = (await git.changedFiles()).map((f) => f.path);
      if (files.length === 0) {
        transition(li, { type: "skip", reason: "no_change", detail: "the working tree has no changes to verify" }, "Fixer", "verify");
        return "no changes";
      }
      const violation = diffGuardViolation(files, deps.config.env.maxFilesPerFix);
      if (violation) {
        await git.discardChanges();
        transition(li, { type: "fail", kind: "diff_guard", reason: violation }, "Fixer", "verify", violation);
        return "diff guard";
      }
      const outcome = await deps.verifier.verify(files);
      if (outcome.status === "failed") {
        await git.discardChanges();
        const lastStep = outcome.steps.at(-1);
        const detail = lastStep ? ` | ${lastStep.command}: ${lastStep.outputTail.slice(-300)}` : "";
        transition(li, { type: "fail", kind: "verify", reason: `${outcome.reason}${detail}` }, "Fixer", "verify", outcome.reason);
        return "verify failed";
      }
      const verified: "passed" | "skipped" = outcome.status === "skipped" ? "skipped" : "passed";
      ledger.update(() => {
        li.files = files;
        li.verify = { status: verified, reason: outcome.reason };
      });
      log("Fixer", "verify", "ok", `${outcome.status}: ${outcome.reason}`, key);
      return outcome.status;
    });
  }

  async function commit(slot: number): Promise<StepResult> {
    return guarded(slot, "Fixer", "commit", "git", async (li) => {
      const key = li.pick.issue.key;
      if (li.record.state !== "fixing" || !li.verify || !li.files) return `nothing to commit (state ${li.record.state})`;
      const existing = await git.findIssueCommit({ branch: li.branch, baseRef: baseRef(), issueKey: key });
      if (existing) {
        transition(li, { type: "fix_committed", sha: existing }, "Fixer", "commit", `commit ${existing.slice(0, 8)} already existed`);
        return "commit already exists";
      }
      const message = buildCommitMessage({ issueKey: key, ruleKey: li.pick.issue.rule, ...(li.summary ? { summary: li.summary } : {}) });
      const sha = await git.commitPaths(message, li.files);
      transition(li, { type: "fix_committed", sha }, "Fixer", "commit", `commit ${sha.slice(0, 8)} on ${li.branch}`);
      return "committed";
    });
  }

  // ---- Gatekeeper -------------------------------------------------------------------------

  async function push(slot: number): Promise<StepResult> {
    return guarded(slot, "Gatekeeper", "push", "git", async (li) => {
      if (li.record.state !== "committed") return `nothing to push (state ${li.record.state})`;
      const remote = await git.remoteBranchSha(li.branch);
      if (remote !== null && remote === li.record.commitSha) {
        log("Gatekeeper", "push", "info", "origin already has this commit, not pushing again", li.pick.issue.key);
      } else {
        await retrying(() => git.push(li.branch));
      }
      transition(li, { type: "pushed" }, "Gatekeeper", "push", li.branch);
      return "pushed";
    });
  }

  async function openPr(slot: number): Promise<StepResult> {
    return guarded(slot, "Gatekeeper", "open_pr", "github", async (li) => {
      if (li.record.state !== "pushed") return `nothing to open (state ${li.record.state})`;
      const { issue } = li.pick;
      const existingPr = await github.findOpenPrForBranch(li.branch);
      let pr: { number: number; url: string };
      if (existingPr) {
        pr = existingPr;
        log("Gatekeeper", "open_pr", "info", `reusing the existing PR #${pr.number}`, issue.key);
      } else {
        await retrying(() => github.ensureLabels(LABEL_SPECS));
        const base = ledger.get().baseBranch ?? "main";
        const title = `[Night Crew] ${issue.rule}: ${li.ruleName ?? "fix"} in ${issue.filePath}`;
        pr = await retrying(() => github.createPr({ branch: li.branch, base, title, body: buildPrBody(li, li.ruleName ?? issue.rule) }));
      }
      transition(li, { type: "pr_opened", prNumber: pr.number, prUrl: pr.url }, "Gatekeeper", "open_pr", pr.url);
      return `PR #${pr.number}`;
    });
  }

  async function gate(slot: number): Promise<StepResult> {
    return guarded(slot, "Gatekeeper", "gate", "gate", async (li) => {
      const state = li.record.state;
      if (state !== "pr_open" && state !== "gate_pending") return `nothing to gate (state ${state})`;
      const prNumber = li.record.prNumber;
      if (prNumber === undefined) throw new Error("the ledger has a PR state without a PR number");
      if (state === "pr_open") transition(li, { type: "gate_started" }, "Gatekeeper", "gate");

      await git.discardChanges();
      await git.checkoutBranch(li.branch, baseRef());
      const files = await git.filesChangedSince(baseRef());
      const evaluation = await deps.gate.evaluate({ baseRef: baseRef(), files, ruleKey: li.pick.issue.rule, tier: li.pick.tier });
      const { decision } = evaluation;
      ledger.update(() => {
        li.gate = { passed: decision.passed, confirmation: decision.confirmation, labels: decision.labels, reasons: decision.reasons };
      });
      await retrying(() => github.addLabels(prNumber, decision.labels));
      const comment = [
        `**Night Crew local gate (ESLint + eslint-plugin-sonarjs, before vs after): ${decision.passed ? "passed" : "failed"}**`,
        `Files analyzed: ${evaluation.filesAnalyzed.join(", ") || "none lintable"}`,
        ...decision.reasons.map((r) => `- ${r}`),
        "Labels: " + decision.labels.map((l) => "`" + l + "`").join(", "),
      ].join("\n");
      await retrying(() => github.comment(prNumber, comment));

      if (decision.passed) {
        const note = decision.confirmation === "on_merge" ? "will be confirmed by SonarQube on merge" : undefined;
        transition(li, { type: "gate_passed", ...(note ? { note } : {}) }, "Gatekeeper", "gate", `labels ${decision.labels.join(", ")}`);
        return "gate passed";
      }
      await github.markDraft(prNumber).catch((err: unknown) => {
        log("Gatekeeper", "gate", "warn", `could not mark PR #${prNumber} as draft: ${err instanceof Error ? err.message : String(err)}`, li.pick.issue.key);
      });
      transition(li, { type: "gate_failed", reason: decision.reasons.join("; ") }, "Gatekeeper", "gate");
      return "gate failed";
    });
  }

  // ---- Reporter ---------------------------------------------------------------------------

  async function report(): Promise<StepResult> {
    deps.writeReport();
    ledger.update((l) => {
      l.workflowDone = true;
    });
    log("Reporter", "report", "ok", "morning report written");
    return { ok: true, note: "report written" };
  }

  // ---- Watch mode -------------------------------------------------------------------------

  /** The quality gate of the target's main branch, as a short status string. Also stored in the ledger. */
  async function checkMainGate(): Promise<string> {
    let status: string;
    try {
      const gateStatus = await deps.sonar.getQualityGate();
      const failing = gateStatus.conditions.filter((c) => c.status === "ERROR").map((c) => c.metricKey);
      status = failing.length > 0 ? `${gateStatus.status} (failing: ${failing.join(", ")})` : gateStatus.status;
    } catch (err) {
      status = `unknown (${err instanceof Error ? err.message : String(err)})`;
    }
    ledger.update((l) => {
      l.mainGate = status;
    });
    return status;
  }

  /** One watch-mode pass: main's gate, the state of our PRs, and issues Scout would pick now that tonight's queue has not seen. */
  async function watchTick(): Promise<string> {
    const parts: string[] = [`main gate ${await checkMainGate()}`];
    try {
      const prs = await github.listNightCrewPrs("all");
      const ours = new Set(Object.values(ledger.get().issues).map((li) => li.record.prNumber));
      const mine = prs.filter((p) => ours.has(p.number));
      const count = (state: string) => mine.filter((p) => p.state === state).length;
      parts.push(`our PRs: ${count("OPEN")} open, ${count("MERGED")} merged, ${count("CLOSED")} closed`);
      const issues = await deps.sonar.searchIssues();
      const open = prs.filter((p) => p.state === "OPEN").map((p) => p.headRefName);
      const fresh = scout({ issues, tiers: deps.config.ruleTiers, openPrBranches: open, maxFixes: 1000 });
      const unseen = fresh.queue.filter((p) => ledger.get().issues[p.issue.key] === undefined);
      parts.push(`${unseen.length} eligible issue(s) not in tonight's queue (left for the next run)`);
    } catch (err) {
      parts.push(`watch check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return parts.join("; ");
  }

  // ---- The workflow -----------------------------------------------------------------------

  const slotTool = (name: string, description: string, run: (slot: number) => Promise<StepResult>): ToolDefinition =>
    tool({
      name,
      description,
      inputSchema: { slot: "number" },
      execute: ({ slot }: { slot: number }) => run(slot),
    }) as unknown as ToolDefinition;

  const tools: ToolDefinition[] = [
    tool({ name: "scout", description: "Scout: pick tonight's SonarQube issues.", inputSchema: {}, execute: () => scoutStep() }) as unknown as ToolDefinition,
    slotTool("fix", "Fixer: ask Tirion to fix one issue.", fix),
    slotTool("verify", "Fixer: verify the fix (tests, tsc, build, lint).", verify),
    slotTool("commit", "Fixer: commit the verified fix.", commit),
    slotTool("push", "Gatekeeper: push the branch.", push),
    slotTool("open_pr", "Gatekeeper: open the pull request.", openPr),
    slotTool("gate", "Gatekeeper: local SonarJS gate and labels.", gate),
    tool({ name: "report", description: "Reporter: write the morning report.", inputSchema: {}, execute: () => report() }) as unknown as ToolDefinition,
  ];
  const toolByName = new Map(tools.map((t) => [t.name, t]));
  const getTool = (name: string): ToolDefinition => {
    const found = toolByName.get(name);
    if (!found) throw new Error(`missing tool ${name}`);
    return found;
  };

  const LANE = ["fix", "verify", "commit", "push", "open_pr", "gate"] as const;

  /** Node ids in execution order. Its length is the "m" in "step n/m". */
  function nodeIds(slots: number): string[] {
    const ids = ["input", "scout"];
    for (let slot = 0; slot < slots; slot++) for (const name of LANE) ids.push(`${name}-${slot}`);
    ids.push("report", "final");
    return ids;
  }

  function workflow(slots: number, scoutBackoffMs = 30_000) {
    const steps = [
      inputStep(),
      toolStep("scout", getTool("scout"), { retry: { maxAttempts: 3, backoffMs: scoutBackoffMs } }),
      ...Array.from({ length: slots }, (_, slot) => LANE.map((name) => toolStep(`${name}-${slot}`, getTool(name), { arguments: { slot } }))).flat(),
      toolStep("report", getTool("report")),
      outputStep("final"),
    ];
    return defineWorkflow({ id: "night-crew", name: "Night Crew", steps }).workflow;
  }

  function createRunner(onEvent: (event: AgentWorkflowStreamEvent) => void | Promise<void>) {
    const registry = new ToolRegistry();
    for (const t of tools) registry.register(t);
    const runtime = new OmegaRuntime({ tools: registry, providers: new ProviderRegistry() });
    return new AgentWorkflowRunner({ runtime, onEvent });
  }

  return {
    handlers: { scout: scoutStep, fix, verify, commit, push, openPr, gate, report },
    workflow,
    nodeIds,
    createRunner,
    watchTick,
    checkMainGate,
  };
}

export type Crew = ReturnType<typeof createCrew>;
