// Per-issue state machine: queued → fixing → committed → pushed → pr_open → gate_pending → passed | failed | skipped.
// Pure: no I/O, no clocks. The ledger persists the records this module returns.

export const ISSUE_STATES = [
  "queued",
  "fixing",
  "committed",
  "pushed",
  "pr_open",
  "gate_pending",
  "passed",
  "failed",
  "skipped",
] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

export type FailureKind = "tirion" | "timeout" | "verify" | "diff_guard" | "git" | "github" | "gate";
export type SkipReason = "quota" | "existing_pr" | "unsafe" | "no_change" | "provider_unavailable";

export type IssueEvent =
  | { type: "start_fix" }
  | { type: "fix_committed"; sha: string }
  | { type: "pushed" }
  | { type: "pr_opened"; prNumber: number; prUrl: string }
  | { type: "gate_started" }
  | { type: "gate_passed"; note?: string }
  | { type: "gate_failed"; reason: string }
  | { type: "fail"; kind: FailureKind; reason: string }
  | { type: "skip"; reason: SkipReason; detail?: string };

export interface IssueRecord {
  issueKey: string;
  state: IssueState;
  commitSha?: string;
  prNumber?: number;
  prUrl?: string;
  failure?: { kind: FailureKind; reason: string };
  skip?: { reason: SkipReason; detail?: string };
  note?: string;
}

export class IllegalTransitionError extends Error {
  readonly from: IssueState;
  readonly event: IssueEvent["type"];

  constructor(from: IssueState, event: IssueEvent["type"]) {
    super(`Illegal transition: event '${event}' is not allowed in state '${from}'`);
    this.name = "IllegalTransitionError";
    this.from = from;
    this.event = event;
  }
}

const TERMINAL: ReadonlySet<IssueState> = new Set(["passed", "failed", "skipped"]);

export function isTerminal(state: IssueState): boolean {
  return TERMINAL.has(state);
}

/** Linear happy path: event type → [required state, next state]. */
const FORWARD: Partial<Record<IssueEvent["type"], readonly [IssueState, IssueState]>> = {
  start_fix: ["queued", "fixing"],
  fix_committed: ["fixing", "committed"],
  pushed: ["committed", "pushed"],
  pr_opened: ["pushed", "pr_open"],
  gate_started: ["pr_open", "gate_pending"],
  gate_passed: ["gate_pending", "passed"],
  gate_failed: ["gate_pending", "failed"],
};

const SKIPPABLE: ReadonlySet<IssueState> = new Set(["queued", "fixing"]);

/** The next state for an event, or an IllegalTransitionError. */
export function nextState(state: IssueState, eventType: IssueEvent["type"]): IssueState {
  if (isTerminal(state)) throw new IllegalTransitionError(state, eventType);
  if (eventType === "fail") return "failed";
  if (eventType === "skip") {
    if (!SKIPPABLE.has(state)) throw new IllegalTransitionError(state, eventType);
    return "skipped";
  }
  const rule = FORWARD[eventType];
  if (!rule || rule[0] !== state) throw new IllegalTransitionError(state, eventType);
  return rule[1];
}

export function newIssueRecord(issueKey: string): IssueRecord {
  return { issueKey, state: "queued" };
}

/** Applies an event and returns a new record. The input is never mutated. */
export function applyEvent(record: IssueRecord, event: IssueEvent): IssueRecord {
  const state = nextState(record.state, event.type);
  const next: IssueRecord = { ...record, state };
  switch (event.type) {
    case "fix_committed":
      next.commitSha = event.sha;
      break;
    case "pr_opened":
      next.prNumber = event.prNumber;
      next.prUrl = event.prUrl;
      break;
    case "gate_passed":
      if (event.note !== undefined) next.note = event.note;
      break;
    case "gate_failed":
      next.failure = { kind: "gate", reason: event.reason };
      break;
    case "fail":
      next.failure = { kind: event.kind, reason: event.reason };
      break;
    case "skip":
      next.skip = event.detail === undefined ? { reason: event.reason } : { reason: event.reason, detail: event.detail };
      break;
    default:
      break;
  }
  return next;
}
