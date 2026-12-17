import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { buildPrBody, diffGuardViolation } from "../src/crew.ts";
import { type Ledger, checkpointPath, createLedgerStore, ledgerPath, newLedger, readJsonFile, writeJsonAtomic } from "../src/ledger.ts";
import { runNight } from "../src/orchestrator.ts";
import { createRunLogger } from "../src/run-log.ts";
import { AUTO_ISSUE, CAREFUL_ISSUE, World, createCrew } from "./crew-world.ts";
import { makeIssue } from "./helpers.ts";

const ledgerFor = (slots: number): Ledger =>
  newLedger({ runId: "r1", logDir: "runs/r1", targetRepo: "o/r", startedAt: "2026-12-21T22:00:00Z", watchUntil: "2026-12-22T07:00:00Z", slots });

function setup(world: World, slots: number) {
  const dir = mkdtempSync(join(tmpdir(), "crew-test-"));
  const store = createLedgerStore(join(dir, "ledger.json"), ledgerFor(slots));
  const logger = createRunLogger({ dir: join(dir, "log") });
  const crew = createCrew(world.deps({ ledger: store, logger, dir }));
  return { dir, store, logger, crew };
}

async function runAll(world: World, slots: number) {
  const s = setup(world, slots);
  const out = await s.crew.createRunner(() => undefined).run(s.crew.workflow(slots, 0), { input: {} });
  return { ...s, out };
}

const states = (store: { get(): Ledger }) => Object.fromEntries(Object.entries(store.get().issues).map(([k, v]) => [k, v.record.state]));

describe("crew workflow", () => {
  it("runs scout → fix → verify → commit → push → PR → gate → report, with tier-specific labels", async () => {
    const world = new World([AUTO_ISSUE, CAREFUL_ISSUE]);
    const { out, store } = await runAll(world, 3); // one slot stays empty
    assert.equal(out.status, "succeeded");
    assert.deepEqual(states(store), { A1: "passed", C1: "passed" });
    assert.equal(world.tirionCalls, 2);
    assert.equal(world.pushes, 2);
    assert.equal(world.prs.length, 2);
    assert.ok(world.prs.every((p) => !p.isDraft), "PRs are normal, not draft");
    assert.deepEqual(world.prLabels.get(1), ["night-crew:ready"]);
    assert.deepEqual(world.prLabels.get(2), ["night-crew:careful-review"], "careful never gets ready");
    assert.equal(store.get().workflowDone, true);
    assert.equal(store.get().tirionCalls, 2);
  });

  it("records a failed verification, never pushes it, and carries on with the next issue", async () => {
    const world = new World([AUTO_ISSUE, CAREFUL_ISSUE]);
    let verifies = 0;
    const s = setup(world, 2);
    const deps = world.deps({ ledger: s.store, logger: s.logger, dir: s.dir });
    const crew = createCrew({ ...deps, verifier: { verify: (files) => (verifies++ === 0 ? Promise.resolve({ status: "failed" as const, reason: "tsc failed", steps: [] }) : deps.verifier.verify(files)) } });
    const out = await crew.createRunner(() => undefined).run(crew.workflow(2, 0), { input: {} });
    assert.equal(out.status, "succeeded");
    assert.deepEqual(states(s.store), { A1: "failed", C1: "passed" });
    assert.equal(s.store.get().issues["A1"]?.record.failure?.kind, "verify");
    assert.equal(world.pushes, 1);
  });

  it("treats a provider drop as skipped (not failed), a decline as skipped, a Tirion error as failed", async () => {
    const world = new World([AUTO_ISSUE, CAREFUL_ISSUE, makeIssue({ key: "A2", filePath: "app/src/c.jsx", effortMinutes: 7, effort: "7min" })]);
    world.tirionBehavior = (key) => ({ A1: "provider_down", A2: "decline", C1: "fail" })[key] as "provider_down" | "decline" | "fail";
    const { store } = await runAll(world, 3);
    assert.deepEqual(states(store), { A1: "skipped", A2: "skipped", C1: "failed" });
    assert.equal(store.get().issues["A1"]?.record.skip?.reason, "provider_unavailable");
    assert.equal(store.get().issues["A2"]?.record.skip?.reason, "unsafe");
    assert.equal(world.pushes, 0);
    assert.equal(world.prs.length, 0);
  });

  it("fails the issue when Tirion changes too many files or a lockfile", () => {
    assert.match(diffGuardViolation(["a", "b", "c", "d"], 3) ?? "", /4 files changed/);
    assert.match(diffGuardViolation(["pkg/package-lock.json"], 3) ?? "", /lockfile/);
    assert.match(diffGuardViolation([".env.local"], 3) ?? "", /\.env/);
    assert.equal(diffGuardViolation(["src/a.ts"], 3), null);
  });

  it("builds a PR body that names the rule, file and issue", () => {
    const li = { pick: { issue: AUTO_ISSUE, tier: "auto" as const }, record: { issueKey: "A1", state: "pushed" as const }, branch: "night-crew/A1", summary: "added htmlFor" };
    const body = buildPrBody(li, "Label rule");
    assert.match(body, /javascript:S6853/);
    assert.match(body, /app\/src\/a\.jsx/);
    assert.match(body, /night-crew:issue=A1/);
  });

  it("is safe to kill at ANY checkpoint: resuming never repeats a commit, push, PR or Tirion call", async () => {
    const slots = 2;
    const total = setup(new World([]), slots).crew.nodeIds(slots).length;
    for (const variant of ["after-save", "before-save"] as const) {
      for (let crashAt = 1; crashAt < total; crashAt++) {
        const world = new World([AUTO_ISSUE, CAREFUL_ISSUE]);
        const s = setup(world, slots);
        const cpFile = join(s.dir, "checkpoint.json");
        let seen = 0;
        const crashing = s.crew.createRunner((event) => {
          if (event.kind !== "workflow.checkpointed") return;
          seen++;
          if (seen === crashAt && variant === "before-save") throw new Error("simulated kill");
          writeJsonAtomic(cpFile, event.checkpoint);
          if (seen === crashAt) throw new Error("simulated kill");
        });
        await crashing.run(s.crew.workflow(slots, 0), { input: {} }).then(
          () => undefined,
          () => undefined,
        );

        if (crashAt <= total - 3) assert.equal(s.store.get().workflowDone, false, `${variant} @${crashAt}: the kill really interrupted the run`);

        // New process: same files on disk, new objects.
        const reloaded = createLedgerStore(s.store.path, readJsonFile<Ledger>(s.store.path) as Ledger);
        const crew = createCrew(world.deps({ ledger: reloaded, logger: s.logger, dir: s.dir }));
        const checkpoint = readJsonFile<AgentWorkflowCheckpoint>(cpFile);
        const runner = crew.createRunner(() => undefined);
        const out = checkpoint
          ? await runner.resume(crew.workflow(slots, 0), { input: checkpoint.state.input as never }, { checkpoint })
          : await runner.run(crew.workflow(slots, 0), { input: {} });
        const label = `${variant} @${crashAt}`;
        assert.equal(out.status, "succeeded", label);
        assert.deepEqual(states(reloaded), { A1: "passed", C1: "passed" }, label);
        assert.equal(world.tirionCalls, 2, `${label}: Tirion calls`);
        assert.equal(world.commitCount, 2, `${label}: commits`);
        assert.equal(world.pushes, 2, `${label}: pushes`);
        assert.equal(world.prs.length, 2, `${label}: PRs`);
      }
    }
  });
});

describe("runNight", () => {
  it("resumes a killed run, logs RESUMED … from step n/m, and writes the morning report", async () => {
    const slots = 2;
    const world = new World([AUTO_ISSUE, CAREFUL_ISSUE]);
    const root = mkdtempSync(join(tmpdir(), "night-root-"));
    const runId = "2026-12-21T22-00-00Z";
    const omegaRuns = join(root, ".omega", "runs");

    // First process: dies right after the 6th checkpoint.
    const first = createLedgerStore(
      ledgerPath(omegaRuns, runId),
      newLedger({ runId, logDir: join("runs", runId), targetRepo: "o/r", startedAt: "2026-12-21T22:00:00Z", watchUntil: "2026-12-22T07:00:00Z", slots }),
    );
    const firstLogger = createRunLogger({ dir: join(root, "runs", runId) });
    const crew1 = createCrew(world.deps({ ledger: first, logger: firstLogger, dir: root }));
    let seen = 0;
    await crew1
      .createRunner((event) => {
        if (event.kind !== "workflow.checkpointed") return;
        writeJsonAtomic(checkpointPath(omegaRuns, runId), event.checkpoint);
        if (++seen === 6) throw new Error("simulated kill");
      })
      .run(crew1.workflow(slots, 0), { input: {} })
      .catch(() => undefined);
    assert.equal(world.prs.length < 2, true, "the kill happened mid-run");

    // Second process.
    const base = world.deps({ ledger: first, logger: firstLogger, dir: root });
    const summary = await runNight({
      config: base.config,
      rootDir: root,
      noWatch: true,
      now: () => new Date("2026-12-21T23:00:00Z"),
      pid: 4242,
      isAlive: () => false,
      reportTemplate: readFileSync(join(import.meta.dirname, "..", "templates", "morning-report.md"), "utf8"),
      writeText: (path, text) => writeJsonAtomic(path, text),
      scoutBackoffMs: 0,
      makeCrew: (ctx) => createCrew({ ...world.deps({ ledger: ctx.ledger, logger: ctx.logger, dir: root }), writeReport: ctx.writeReport }),
    });
    assert.equal(summary.resumed, true);
    assert.equal(summary.runId, runId);
    assert.equal(summary.status, "complete");
    assert.equal(summary.ledger.resumes.length, 1);
    assert.deepEqual(states({ get: () => summary.ledger }), { A1: "passed", C1: "passed" });
    assert.equal(world.tirionCalls, 2);
    assert.equal(world.pushes, 2);
    assert.equal(world.prs.length, 2);

    const log = readFileSync(join(root, "runs", runId, "run.log"), "utf8");
    assert.match(log, /RESUMED run=2026-12-21T22-00-00Z from step \d+\/\d+ \(issue \S+, state \S+\)/);
    assert.match(log, /^\d{4}-\d\d-\d\dT[\d:.]+Z \[\w+\] step=\S+/m);
    const report = JSON.parse(readFileSync(join(root, "runs", runId, "morning-report.md"), "utf8")) as string;
    assert.match(report, /Crashes recovered \| 1/);
    assert.match(report, /\/pull\/1\)/);
    assert.match(report, /process stopped during/);
  });

  it("refuses to run while another live process holds the lock", async () => {
    const root = mkdtempSync(join(tmpdir(), "night-lock-"));
    const world = new World([]);
    const s = setup(world, 1);
    const base = world.deps({ ledger: s.store, logger: s.logger, dir: s.dir });
    const common = {
      config: base.config,
      rootDir: root,
      noWatch: true,
      reportTemplate: "",
      writeText: () => undefined,
      makeCrew: () => createCrew(base),
    };
    writeJsonAtomic(join(root, ".omega", "night-run.lock"), 1);
    await assert.rejects(runNight({ ...common, pid: 2, isAlive: () => true }), /holds/);
  });
});
