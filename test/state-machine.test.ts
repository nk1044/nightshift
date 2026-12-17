import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ISSUE_STATES,
  IllegalTransitionError,
  type IssueEvent,
  type IssueRecord,
  applyEvent,
  isTerminal,
  newIssueRecord,
  nextState,
} from "../src/domain/state-machine.ts";

function run(events: IssueEvent[]): IssueRecord {
  return events.reduce(applyEvent, newIssueRecord("K1"));
}

const HAPPY: IssueEvent[] = [
  { type: "start_fix" },
  { type: "fix_committed", sha: "abc123" },
  { type: "pushed" },
  { type: "pr_opened", prNumber: 7, prUrl: "https://github.com/o/r/pull/7" },
  { type: "gate_started" },
];

describe("state machine", () => {
  it("walks the happy path to passed and keeps the facts", () => {
    const rec = run([...HAPPY, { type: "gate_passed", note: "on merge" }]);
    assert.equal(rec.state, "passed");
    assert.equal(rec.commitSha, "abc123");
    assert.equal(rec.prNumber, 7);
    assert.equal(rec.prUrl, "https://github.com/o/r/pull/7");
    assert.equal(rec.note, "on merge");
  });

  it("goes through every intermediate state in order", () => {
    const seen: string[] = [];
    let rec = newIssueRecord("K1");
    seen.push(rec.state);
    for (const e of [...HAPPY, { type: "gate_passed" } as const]) {
      rec = applyEvent(rec, e);
      seen.push(rec.state);
    }
    assert.deepEqual(seen, ["queued", "fixing", "committed", "pushed", "pr_open", "gate_pending", "passed"]);
  });

  it("gate_failed ends in failed with kind gate", () => {
    const rec = run([...HAPPY, { type: "gate_failed", reason: "S6853 still fires" }]);
    assert.equal(rec.state, "failed");
    assert.deepEqual(rec.failure, { kind: "gate", reason: "S6853 still fires" });
  });

  it("fail is allowed from every non-terminal state", () => {
    for (const state of ISSUE_STATES.filter((s) => !isTerminal(s))) {
      assert.equal(nextState(state, "fail"), "failed", state);
    }
  });

  it("skip is only allowed from queued and fixing", () => {
    assert.equal(nextState("queued", "skip"), "skipped");
    assert.equal(nextState("fixing", "skip"), "skipped");
    for (const state of ["committed", "pushed", "pr_open", "gate_pending"] as const) {
      assert.throws(() => nextState(state, "skip"), IllegalTransitionError, state);
    }
  });

  it("records the skip reason and detail", () => {
    const rec = run([{ type: "skip", reason: "quota", detail: "provider unavailable" }]);
    assert.equal(rec.state, "skipped");
    assert.deepEqual(rec.skip, { reason: "quota", detail: "provider unavailable" });
  });

  it("terminal states accept no events", () => {
    const events: IssueEvent["type"][] = ["start_fix", "fix_committed", "pushed", "pr_opened", "gate_started", "gate_passed", "gate_failed", "fail", "skip"];
    for (const state of ["passed", "failed", "skipped"] as const) {
      for (const event of events) assert.throws(() => nextState(state, event), IllegalTransitionError, `${state}/${event}`);
    }
  });

  it("rejects out-of-order events", () => {
    assert.throws(() => applyEvent(newIssueRecord("K"), { type: "pushed" }), IllegalTransitionError);
    assert.throws(() => run([{ type: "start_fix" }, { type: "start_fix" }]), IllegalTransitionError);
    assert.throws(() => run([{ type: "start_fix" }, { type: "pr_opened", prNumber: 1, prUrl: "u" }]), IllegalTransitionError);
    assert.throws(() => run([...HAPPY.slice(0, 4), { type: "gate_passed" }]), IllegalTransitionError);
  });

  it("the error names the state and the event", () => {
    try {
      nextState("queued", "pushed");
      assert.fail("expected a throw");
    } catch (err) {
      assert.ok(err instanceof IllegalTransitionError);
      assert.equal(err.from, "queued");
      assert.equal(err.event, "pushed");
      assert.match(err.message, /'pushed'.*'queued'/);
    }
  });

  it("never mutates the input record", () => {
    const rec = newIssueRecord("K1");
    const frozen = Object.freeze({ ...rec });
    const next = applyEvent(frozen, { type: "start_fix" });
    assert.equal(frozen.state, "queued");
    assert.equal(next.state, "fixing");
  });
});
