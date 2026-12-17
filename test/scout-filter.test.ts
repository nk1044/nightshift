import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { globToRegExp, matchesAnyGlob } from "../src/domain/glob.ts";
import { BRANCH_PREFIX, branchForIssue, commitMarker, issueKeyFromBranch } from "../src/domain/naming.ts";
import { classifyRule, parseEffortMinutes, scout } from "../src/domain/scout-filter.ts";
import { fixtureIssues, makeIssue, realRuleTiers } from "./helpers.ts";

const tiers = realRuleTiers();

describe("glob", () => {
  it("matches the skip patterns", () => {
    const p = tiers.skipPathPatterns;
    assert.ok(matchesAnyGlob("node_modules/x/index.js", p));
    assert.ok(matchesAnyGlob("app/node_modules/x/index.js", p));
    assert.ok(matchesAnyGlob("app/dist/main.js", p));
    assert.ok(matchesAnyGlob("app/src/a.test.tsx", p));
    assert.ok(matchesAnyGlob("app/src/a.spec.ts", p));
    assert.ok(matchesAnyGlob("app/src/__tests__/a.ts", p));
    assert.ok(matchesAnyGlob("public/vendor.min.js", p));
    assert.ok(!matchesAnyGlob("test/index.js", p));
    assert.ok(!matchesAnyGlob("app/src/contest.ts", p));
    assert.ok(!matchesAnyGlob("app/distribution/a.js", p));
  });

  it("* stays inside a segment, ? is one character, regex characters are literal", () => {
    assert.ok(globToRegExp("a/*.js").test("a/b.js"));
    assert.ok(!globToRegExp("a/*.js").test("a/b/c.js"));
    assert.ok(globToRegExp("a/**/c.js").test("a/b/x/c.js"));
    assert.ok(globToRegExp("a/**/c.js").test("a/c.js"));
    assert.ok(globToRegExp("a?.js").test("ab.js"));
    assert.ok(!globToRegExp("a?.js").test("a/.js"));
    assert.ok(!globToRegExp("a.js").test("aXjs"));
    assert.ok(globToRegExp("[x](1)+.js").test("[x](1)+.js"));
  });
});

describe("naming", () => {
  it("round-trips branch names", () => {
    assert.equal(branchForIssue("AaK-1"), `${BRANCH_PREFIX}AaK-1`);
    assert.equal(issueKeyFromBranch("night-crew/AaK-1"), "AaK-1");
    assert.equal(issueKeyFromBranch("feature/night-crew/x"), null);
    assert.equal(issueKeyFromBranch("night-crew/"), null);
    assert.equal(commitMarker("AaK-1"), "night-crew(AaK-1)");
  });
});

describe("classifyRule", () => {
  it("classifies by tier, patterns and default", () => {
    assert.equal(classifyRule("javascript:S6853", tiers), "auto");
    assert.equal(classifyRule("typescript:S6848", tiers), "auto");
    assert.equal(classifyRule("javascript:S9383", tiers), "careful");
    assert.equal(classifyRule("typescript:S9383", tiers), "careful");
    assert.equal(classifyRule("jssecurity:S5145", tiers), "report-only");
    assert.equal(classifyRule("javascript:S2189", tiers), "report-only");
    assert.equal(classifyRule("docker:S6506", tiers), "report-only"); // not listed → report-only
    assert.equal(classifyRule("unknown:S1", tiers), "report-only");
  });

  it("report-only wins when a rule is in both lists", () => {
    const both = { ...tiers, reportOnly: { ...tiers.reportOnly, rules: { "javascript:S6853": "x" } } };
    assert.equal(classifyRule("javascript:S6853", both), "report-only");
  });
});

describe("parseEffortMinutes", () => {
  it("parses SonarQube effort strings", () => {
    assert.equal(parseEffortMinutes("5min"), 5);
    assert.equal(parseEffortMinutes("1h"), 60);
    assert.equal(parseEffortMinutes("1h30min"), 90);
    assert.equal(parseEffortMinutes("2d"), 960);
    assert.ok(parseEffortMinutes(undefined) > 100000);
    assert.ok(parseEffortMinutes("soon") > 100000);
  });
});

describe("scout on the real SonarQube fixture", () => {
  const issues = fixtureIssues();

  it("normalises all 62 issues with a repo-relative path", () => {
    assert.equal(issues.length, 62);
    assert.ok(issues.every((i) => i.filePath !== "" && !i.filePath.includes(":")));
    assert.ok(issues.some((i) => i.filePath === "api-server/Dockerfile"));
  });

  it("partitions every issue exactly once and puts auto before careful", () => {
    const r = scout({ issues, tiers, openPrBranches: [], maxFixes: 1000 });
    assert.equal(r.queue.length + r.reportOnly.length + r.skipped.length, 62);
    assert.equal(r.queue.filter((p) => p.tier === "auto").length, 18);
    assert.equal(r.queue.filter((p) => p.tier === "careful").length, 33);
    assert.equal(r.reportOnly.length, 11);
    const firstCareful = r.queue.findIndex((p) => p.tier === "careful");
    assert.ok(r.queue.slice(0, firstCareful).every((p) => p.tier === "auto"));
    assert.ok(r.queue.slice(firstCareful).every((p) => p.tier === "careful"));
    assert.ok(r.reportOnly.some((i) => i.rule.startsWith("jssecurity:")));
  });

  it("sorts by effort within a tier", () => {
    const r = scout({ issues, tiers, openPrBranches: [], maxFixes: 1000 });
    for (const tier of ["auto", "careful"] as const) {
      const efforts = r.queue.filter((p) => p.tier === tier).map((p) => p.issue.effortMinutes);
      assert.deepEqual(efforts, [...efforts].sort((a, b) => a - b), tier);
    }
  });

  it("caps the queue and records the rest as over_cap", () => {
    const r = scout({ issues, tiers, openPrBranches: [], maxFixes: 12 });
    assert.equal(r.queue.length, 12);
    assert.ok(r.queue.every((p) => p.tier === "auto"));
    assert.equal(r.skipped.filter((s) => s.reason === "over_cap").length, 51 - 12);
  });

  it("is deterministic", () => {
    const a = scout({ issues, tiers, openPrBranches: [], maxFixes: 20 });
    const b = scout({ issues: [...issues].reverse(), tiers, openPrBranches: [], maxFixes: 20 });
    assert.deepEqual(a.queue.map((p) => p.issue.key), b.queue.map((p) => p.issue.key));
  });

  it("skips issues that already have an open night-crew PR", () => {
    const first = scout({ issues, tiers, openPrBranches: [], maxFixes: 3 }).queue.map((p) => p.issue.key);
    const r = scout({ issues, tiers, openPrBranches: [`night-crew/${first[0]}`, "feature/other"], maxFixes: 3 });
    assert.ok(!r.queue.some((p) => p.issue.key === first[0]));
    assert.ok(r.skipped.some((s) => s.issue.key === first[0] && s.reason === "existing_pr"));
    assert.equal(r.queue.length, 3);
  });
});

describe("scout rules", () => {
  const run = (issuesIn: ReturnType<typeof makeIssue>[], extra: { openPrBranches?: string[]; maxFixes?: number } = {}) =>
    scout({ issues: issuesIn, tiers, openPrBranches: extra.openPrBranches ?? [], maxFixes: extra.maxFixes ?? 10 });

  it("skips test, generated and dependency paths", () => {
    const r = run([
      makeIssue({ key: "a", filePath: "app/src/a.test.tsx" }),
      makeIssue({ key: "b", filePath: "app/dist/a.js" }),
      makeIssue({ key: "c", filePath: "app/node_modules/x/a.js" }),
      makeIssue({ key: "d", filePath: "app/src/ok.jsx" }),
    ]);
    assert.deepEqual(r.queue.map((p) => p.issue.key), ["d"]);
    assert.equal(r.skipped.filter((s) => s.reason === "skip_path").length, 3);
  });

  it("keeps a report-only issue in a skipped path out of 'Needs you'", () => {
    const r = run([makeIssue({ key: "a", rule: "jssecurity:S5145", filePath: "x/a.test.js" })]);
    assert.equal(r.reportOnly.length, 0);
  });

  it("drops duplicates and issues that are not open", () => {
    const r = run([
      makeIssue({ key: "a" }),
      makeIssue({ key: "a" }),
      makeIssue({ key: "b", status: "CLOSED" }),
      makeIssue({ key: "c", status: "RESOLVED" }),
      makeIssue({ key: "d", status: "CONFIRMED" }),
      makeIssue({ key: "e", status: "REOPENED" }),
    ]);
    assert.deepEqual(r.queue.map((p) => p.issue.key).sort(), ["a", "d", "e"]);
    assert.deepEqual(r.skipped.map((s) => s.reason).sort(), ["duplicate", "not_open", "not_open"]);
  });

  it("skips project-level issues that have no file", () => {
    const r = run([makeIssue({ key: "a", filePath: "", component: "proj" })]);
    assert.equal(r.queue.length, 0);
    assert.equal(r.skipped[0]?.reason, "no_file");
  });

  it("orders auto, then careful, then effort, then a stable tie-break", () => {
    const r = run([
      makeIssue({ key: "c1", rule: "javascript:S9383", effortMinutes: 1 }),
      makeIssue({ key: "a2", rule: "javascript:S6853", effortMinutes: 30, filePath: "z.jsx" }),
      makeIssue({ key: "a1", rule: "javascript:S6853", effortMinutes: 5, filePath: "z.jsx", line: 9 }),
      makeIssue({ key: "a0", rule: "javascript:S6853", effortMinutes: 5, filePath: "a.jsx", line: 50 }),
      makeIssue({ key: "a3", rule: "javascript:S6853", effortMinutes: 5, filePath: "z.jsx", line: 2 }),
    ]);
    assert.deepEqual(r.queue.map((p) => p.issue.key), ["a0", "a3", "a1", "a2", "c1"]);
  });

  it("a cap of 0 queues nothing and rejects invalid caps", () => {
    const r = run([makeIssue({ key: "a" })], { maxFixes: 0 });
    assert.equal(r.queue.length, 0);
    assert.equal(r.skipped[0]?.reason, "over_cap");
    assert.throws(() => run([], { maxFixes: -1 }), RangeError);
    assert.throws(() => run([], { maxFixes: 1.5 }), RangeError);
  });

  it("an open PR does not hide a report-only issue", () => {
    const r = run([makeIssue({ key: "s", rule: "jssecurity:S5145" })], { openPrBranches: ["night-crew/s"] });
    assert.equal(r.reportOnly.length, 1);
  });
});
