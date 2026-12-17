import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { TemplateError, renderTemplate } from "../src/domain/template.ts";
import { applyEvent, newIssueRecord } from "../src/domain/state-machine.ts";
import { createLedgerStore, findUnfinishedRun, inFlightIssue, ledgerPath, newLedger, readJsonFile } from "../src/ledger.ts";
import { LockError, acquireLock, describeProgress, nextOccurrence, runIdFor } from "../src/orchestrator.ts";
import { buildReportData, formatDuration, renderMorningReport } from "../src/report.ts";
import { createRunLogger, formatLine, startHeartbeat } from "../src/run-log.ts";
import { ROOT, makeIssue, realRuleTiers } from "./helpers.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "night-support-"));
const base = () =>
  newLedger({ runId: "r1", logDir: "runs/r1", targetRepo: "o/r", startedAt: "2026-12-21T22:00:00Z", watchUntil: "2026-12-22T07:00:00Z", slots: 3 });

describe("template", () => {
  it("substitutes variables, repeats sections and drops standalone tag lines", () => {
    const tpl = "Hi {{name}}\n{{#items}}\n- {{id}} of {{name}}\n{{/items}}\n{{#none}}\nnever\n{{/none}}\nbye";
    assert.equal(renderTemplate(tpl, { name: "N", items: [{ id: 1 }, { id: 2 }], none: [] }), "Hi N\n- 1 of N\n- 2 of N\nbye");
  });

  it("does not re-parse substituted values and rejects unknown names", () => {
    assert.equal(renderTemplate("{{a}}", { a: "{{b}}" }), "{{b}}");
    assert.throws(() => renderTemplate("{{missing}}", {}), TemplateError);
    assert.throws(() => renderTemplate("{{#s}}x", { s: [] }), /never closed/);
    assert.throws(() => renderTemplate("{{oops", {}), /unterminated/);
  });

  it("renders the real fixer prompt template", () => {
    const text = renderTemplate(readFileSync(join(ROOT, "prompts", "fixer-task.md"), "utf8"), {
      ruleKey: "javascript:S6853", ruleName: "n", filePath: "a.jsx", line: 3, message: "m", tier: "auto", ruleDescription: "d", maxFiles: 3,
    });
    assert.match(text, /Rule: `javascript:S6853`/);
    assert.doesNotMatch(text, /\{\{/);
  });
});

describe("ledger", () => {
  it("saves atomically after every update and finds unfinished runs", () => {
    const runs = join(tmp(), "runs");
    const store = createLedgerStore(ledgerPath(runs, "r1"), base());
    store.update((l) => {
      l.scouted = true;
    });
    assert.equal(readJsonFile<{ scouted: boolean }>(store.path)?.scouted, true);
    assert.equal(existsSync(`${store.path}.tmp`), false);
    assert.equal(findUnfinishedRun(runs)?.runId, "r1");
    store.update((l) => {
      l.status = "complete";
    });
    assert.equal(findUnfinishedRun(runs), null);
    assert.equal(findUnfinishedRun(join(runs, "missing")), null);
  });

  it("ignores an unreadable ledger and reports the first unfinished issue as in flight", () => {
    const runs = join(tmp(), "runs");
    createLedgerStore(ledgerPath(runs, "a"), base());
    createLedgerStore(ledgerPath(runs, "b"), base());
    writeFileSync(ledgerPath(runs, "b"), "{ not json");
    assert.equal(findUnfinishedRun(runs)?.runId, "r1"); // run "a"

    const l = base();
    const mk = (key: string, state: "passed" | "pushed") => {
      let record = newIssueRecord(key);
      if (state === "passed") for (const e of [{ type: "start_fix" }, { type: "fix_committed", sha: "s" }, { type: "pushed" }, { type: "pr_opened", prNumber: 1, prUrl: "u" }, { type: "gate_started" }, { type: "gate_passed" }] as const) record = applyEvent(record, e);
      else for (const e of [{ type: "start_fix" }, { type: "fix_committed", sha: "s" }, { type: "pushed" }] as const) record = applyEvent(record, e);
      return { pick: { issue: makeIssue({ key }), tier: "auto" as const }, record, branch: `night-crew/${key}` };
    };
    l.queue = ["x", "y"];
    l.issues = { x: mk("x", "passed"), y: mk("y", "pushed") };
    assert.equal(inFlightIssue(l)?.pick.issue.key, "y");
    assert.match(describeProgress(l), /working on y \(pushed\); 1\/2 issues finished \(1 passed/);
  });
});

describe("run log", () => {
  it("writes a timestamped human line and a JSON event, and never rewrites old lines", () => {
    const dir = tmp();
    const times = [new Date("2026-12-21T22:00:00.000Z"), new Date("2026-12-21T22:00:01.000Z")];
    const echoed: string[] = [];
    const logger = createRunLogger({ dir, now: () => times.shift() as Date, echo: (l) => echoed.push(l) });
    logger.log({ agent: "Fixer", step: "fix", outcome: "ok", message: "queued → fixing", issueKey: "K1" });
    logger.log({ agent: "Scout", step: "scout", outcome: "info", message: "hello" });
    const lines = readFileSync(join(dir, "run.log"), "utf8").trim().split("\n");
    assert.equal(lines[0], "2026-12-21T22:00:00.000Z [Fixer] step=fix issue=K1 outcome=ok :: queued → fixing");
    assert.equal(lines.length, 2);
    assert.deepEqual(echoed, lines);
    const events = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.equal(events[0]?.["agent"], "Fixer");
    assert.equal(events[0]?.["at"], "2026-12-21T22:00:00.000Z");
    assert.equal(formatLine("T", { agent: "Scout", step: "s", outcome: "warn", message: "m" }), "T [Scout] step=s outcome=warn :: m");
  });

  it("heartbeat logs on each tick and stops", () => {
    const logger = createRunLogger({ dir: tmp() });
    let tick: () => void = () => undefined;
    let cleared: unknown;
    const stop = startHeartbeat({ logger, intervalMs: 600_000, describe: () => "alive", setIntervalFn: (fn) => ((tick = fn), "h"), clearIntervalFn: (h) => (cleared = h) });
    tick();
    tick();
    stop();
    assert.equal(cleared, "h");
    assert.equal(readFileSync(join(logger.dir, "run.log"), "utf8").match(/step=heartbeat .* :: alive/g)?.length, 2);
  });
});

describe("lock and time helpers", () => {
  it("takes over a stale lock, refuses a live one, releases only its own", () => {
    const file = join(tmp(), "lock");
    const a = acquireLock(file, 10, () => false);
    assert.throws(() => acquireLock(file, 11, () => true), LockError);
    const b = acquireLock(file, 11, () => false); // pid 10 is dead
    a.release(); // not the owner any more: must not delete
    assert.equal(existsSync(file), true);
    b.release();
    assert.equal(existsSync(file), false);
  });

  it("nextOccurrence is strictly in the future; runIdFor is filename-safe", () => {
    const now = new Date(2026, 11, 21, 22, 0, 0);
    assert.equal(nextOccurrence(now, 7, 0).getTime(), new Date(2026, 11, 22, 7, 0, 0).getTime());
    assert.equal(nextOccurrence(now, 23, 30).getTime(), new Date(2026, 11, 21, 23, 30, 0).getTime());
    assert.equal(nextOccurrence(now, 22, 0).getTime(), new Date(2026, 11, 22, 22, 0, 0).getTime());
    assert.equal(runIdFor(new Date("2026-12-21T22:00:00.123Z")), "2026-12-21T22-00-00Z");
  });
});

describe("morning report", () => {
  it("fills the real template from the ledger: ready, careful, failed, needs you, resumes", () => {
    const l = base();
    const flow = ["start_fix", "fix_committed", "pushed", "pr_opened", "gate_started"] as const;
    const passed = (key: string, tier: "auto" | "careful", rule: string, n: number) => {
      let record = newIssueRecord(key);
      for (const t of flow) {
        if (t === "fix_committed") record = applyEvent(record, { type: t, sha: "s" });
        else if (t === "pr_opened") record = applyEvent(record, { type: t, prNumber: n, prUrl: `https://x/pull/${n}` });
        else record = applyEvent(record, { type: t });
      }
      record = applyEvent(record, { type: "gate_passed", note: "will be confirmed by SonarQube on merge" });
      return { pick: { issue: makeIssue({ key, rule }), tier }, record, branch: `night-crew/${key}`, summary: "did it" };
    };
    l.queue = ["A", "C", "F"];
    l.issues = {
      A: passed("A", "auto", "javascript:S6853", 1),
      C: passed("C", "careful", "javascript:S9383", 2),
      F: { pick: { issue: makeIssue({ key: "F" }), tier: "auto" }, record: applyEvent(applyEvent(newIssueRecord("F"), { type: "start_fix" }), { type: "fail", kind: "verify", reason: "tsc failed" }), branch: "night-crew/F" },
    };
    l.reportOnly = [makeIssue({ key: "R", rule: "javascript:S2189", message: "infinite loop" })];
    l.scoutSkipped = [{ issueKey: "Z", ruleKey: "javascript:S6853", reason: "existing_pr" }, { issueKey: "Y", ruleKey: "x", reason: "skip_path" }];
    l.resumes = [{ at: "2026-12-21T23:10:00Z", issueKey: "C", state: "pushed", step: 9, total: 20 }];
    l.tirionCalls = 4;
    l.tirionRetries = 1;
    l.mainGate = "OK";
    const template = readFileSync(join(ROOT, "templates", "morning-report.md"), "utf8");
    const text = renderMorningReport(template, l, { endedAt: "2026-12-22T07:00:00Z", ruleTiers: realRuleTiers() });
    const data = buildReportData(l, { endedAt: "2026-12-22T07:00:00Z", ruleTiers: realRuleTiers() });
    assert.equal(data["skippedCount"], 1, "only quota and existing-PR skips are counted");
    assert.match(text, /\(9h 00m\)/);
    assert.match(text, /\| ✅ Fixed, gate passed, ready to merge \| 1 \|/);
    assert.match(text, /\[#1\]\(https:\/\/x\/pull\/1\) `javascript:S6853`/);
    assert.match(text, /\*\*Why careful:\*\* Promises should not be left unhandled/);
    assert.match(text, /`F` `javascript:S6853` in `app\/src\/a\.jsx`: \*\*verify\*\*: tsc failed/);
    assert.match(text, /`javascript:S2189` in `app\/src\/a\.jsx:1`: Loops should not be infinite/);
    assert.match(text, /process stopped during `pushed` of `C`, resumed from step 9\/20/);
    assert.match(text, /Target `main` quality gate: \*\*OK\*\*/);
    assert.match(text, /Tirion calls: 4 \(1 retried\)/);
    assert.doesNotMatch(text, /\{\{/);
    assert.equal(formatDuration("2026-12-21T22:00:00Z", "2026-12-21T22:42:00Z"), "42m");
  });
});
