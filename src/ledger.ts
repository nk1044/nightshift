// Durable per-run ledger: .omega/runs/<runId>/ledger.json, rewritten (tmp file + rename) after every transition.
// It is the source of truth for "what is already done". Omega's checkpoint only says which workflow
// nodes finished; the ledger says what each issue achieved, so a node that re-runs finds its work done.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type IssueRecord, isTerminal } from "./domain/state-machine.ts";
import type { ScoutPick } from "./domain/scout-filter.ts";
import type { SonarIssue } from "./domain/types.ts";

export interface LedgerIssue {
  pick: ScoutPick;
  record: IssueRecord;
  branch: string;
  ruleName?: string;
  /** Tirion finished and left changes in the working tree (set before verify). */
  tirionDone?: boolean;
  tirion?: { status: string; attempts: number; detail: string };
  /** One-line summary from the Fixer's `FIXED:` message. */
  summary?: string;
  /** Repo-relative files the fix touches. */
  files?: string[];
  verify?: { status: "passed" | "skipped"; reason: string };
  gate?: { passed: boolean; confirmation: "local" | "on_merge"; labels: string[]; reasons: string[] };
}

export interface ResumeEvent {
  at: string;
  issueKey: string | null;
  state: string;
  step: number;
  total: number;
}

export interface ScoutSkip {
  issueKey: string;
  ruleKey: string;
  reason: string;
}

export type RunStatus = "running" | "complete" | "failed";

export interface Ledger {
  version: 1;
  runId: string;
  /** Directory of run.log, events.jsonl and morning-report.md (relative to the Night Crew root). */
  logDir: string;
  targetRepo: string;
  startedAt: string;
  endedAt?: string;
  /** Watch mode ends at this time (ISO). */
  watchUntil: string;
  status: RunStatus;
  /** Number of per-issue slots in the workflow graph (MAX_FIXES_PER_NIGHT at the start). Fixed for the run. */
  slots: number;
  scouted: boolean;
  baseBranch?: string;
  /** Issue keys in fix order. Slot i of the workflow works on queue[i]. */
  queue: string[];
  issues: Record<string, LedgerIssue>;
  reportOnly: SonarIssue[];
  scoutSkipped: ScoutSkip[];
  resumes: ResumeEvent[];
  tirionCalls: number;
  tirionRetries: number;
  /** Set when Tirion's provider dropped for an issue; the next fix waits a cool-down first. */
  providerDropAt?: string;
  workflowDone: boolean;
  workflowError?: string;
  mainGate?: string;
}

export function newLedger(args: {
  runId: string;
  logDir: string;
  targetRepo: string;
  startedAt: string;
  watchUntil: string;
  slots: number;
}): Ledger {
  return {
    version: 1,
    ...args,
    status: "running",
    scouted: false,
    queue: [],
    issues: {},
    reportOnly: [],
    scoutSkipped: [],
    resumes: [],
    tirionCalls: 0,
    tirionRetries: 0,
    workflowDone: false,
  };
}

/** Writes JSON to `path` through a temporary file, so a kill mid-write leaves the previous version whole. */
export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

export function readJsonFile<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function ledgerPath(omegaRunsDir: string, runId: string): string {
  return join(omegaRunsDir, runId, "ledger.json");
}

export function checkpointPath(omegaRunsDir: string, runId: string): string {
  return join(omegaRunsDir, runId, "checkpoint.json");
}

export interface LedgerStore {
  readonly path: string;
  get(): Ledger;
  /** Applies `mutate` to the ledger and saves it before returning. */
  update<T>(mutate: (ledger: Ledger) => T): T;
}

export function createLedgerStore(path: string, ledger: Ledger): LedgerStore {
  const store: LedgerStore = {
    path,
    get: () => ledger,
    update: (mutate) => {
      const result = mutate(ledger);
      writeJsonAtomic(path, ledger);
      return result;
    },
  };
  writeJsonAtomic(path, ledger);
  return store;
}

/** The newest run whose ledger says it is still running (crashed or killed), or null. */
export function findUnfinishedRun(omegaRunsDir: string): Ledger | null {
  if (!existsSync(omegaRunsDir)) return null;
  const ids = readdirSync(omegaRunsDir).sort().reverse();
  for (const id of ids) {
    let ledger: Ledger | null = null;
    try {
      ledger = readJsonFile<Ledger>(ledgerPath(omegaRunsDir, id));
    } catch {
      continue; // an unreadable ledger is not resumable; the next run starts fresh
    }
    if (ledger?.version === 1 && ledger.status === "running") return ledger;
  }
  return null;
}

/** The issue a restart picks up: the first one in queue order that has not reached a terminal state. */
export function inFlightIssue(ledger: Ledger): LedgerIssue | null {
  for (const key of ledger.queue) {
    const issue = ledger.issues[key];
    if (issue && !isTerminal(issue.record.state)) return issue;
  }
  return null;
}
