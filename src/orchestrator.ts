// Orchestrator: lock, resume-or-start, run the one Omega workflow, watch mode, final report.
//
// Resume: a ledger whose status is still "running" is an unfinished run (the process was killed).
// It is picked up on the next start: the Omega checkpoint says which nodes finished, the ledger says what
// each issue achieved, and the log gets one line `RESUMED run=<id> from step n/m (issue <key>, state <state>)`.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import type { AppConfig } from "./config.ts";
import { isTerminal } from "./domain/state-machine.ts";
import type { Crew } from "./crew.ts";
import {
  type Ledger,
  type LedgerStore,
  checkpointPath,
  createLedgerStore,
  findUnfinishedRun,
  inFlightIssue,
  ledgerPath,
  newLedger,
  readJsonFile,
  writeJsonAtomic,
} from "./ledger.ts";
import { renderMorningReport } from "./report.ts";
import { type RunLogger, createRunLogger, startHeartbeat } from "./run-log.ts";

export class LockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockError";
  }
}

export interface Lock {
  release(): void;
}

/** One Night Crew process at a time. A lock file left by a dead process is taken over. */
export function acquireLock(file: string, pid: number, isAlive: (pid: number) => boolean): Lock {
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, String(pid), { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    const owner = Number(readFileSync(file, "utf8").trim());
    if (Number.isInteger(owner) && owner > 0 && owner !== pid && isAlive(owner)) {
      throw new LockError(`another Night Crew process (pid ${owner}) holds ${file}`);
    }
    writeFileSync(file, String(pid));
  }
  return {
    release() {
      try {
        if (readFileSync(file, "utf8").trim() === String(pid)) unlinkSync(file);
      } catch {
        // already gone
      }
    },
  };
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The next local time of day HH:MM strictly after `now`. */
export function nextOccurrence(now: Date, hour: number, minute: number): Date {
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

/** `2026-12-21T22-00-00Z`: an ISO timestamp that is safe in a file name. */
export function runIdFor(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z").replaceAll(":", "-");
}

export interface RunContext {
  runId: string;
  ledger: LedgerStore;
  logger: RunLogger;
  /** Renders the morning report from the current ledger and writes it to runs/<runId>/morning-report.md. */
  writeReport: () => void;
}

export interface OrchestratorDeps {
  config: AppConfig;
  /** Night Crew repo root (absolute). */
  rootDir: string;
  makeCrew: (ctx: RunContext) => Crew;
  reportTemplate: string;
  writeText: (path: string, text: string) => void;
  /** Skip watch mode (scripts/try-one.sh). */
  noWatch: boolean;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  echo?: (line: string) => void;
  /** Default 30 min. */
  watchIntervalMs?: number;
  /** Default 10 min. */
  heartbeatMs?: number;
  scoutBackoffMs?: number;
}

export interface RunSummary {
  runId: string;
  resumed: boolean;
  status: Ledger["status"];
  logDir: string;
  ledger: Ledger;
}

export function describeProgress(ledger: Ledger): string {
  const issues = ledger.queue.map((k) => ledger.issues[k]).filter((x) => x !== undefined);
  const count = (state: string) => issues.filter((i) => i.record.state === state).length;
  const done = issues.filter((i) => isTerminal(i.record.state)).length;
  const live = inFlightIssue(ledger);
  let where = ledger.workflowDone ? "watch mode" : "between issues";
  if (live) where = `working on ${live.pick.issue.key} (${live.record.state})`;
  return (
    `run ${ledger.runId}: ${where}; ${done}/${issues.length} issues finished ` +
    `(${count("passed")} passed, ${count("failed")} failed, ${count("skipped")} skipped); Tirion calls ${ledger.tirionCalls}`
  );
}

/** The 1-based workflow step a restart continues from: the first node the checkpoint had not run yet. */
function resumeStep(ids: readonly string[], checkpoint: AgentWorkflowCheckpoint | null): number {
  const next = checkpoint?.nextNodeIds[0];
  if (!checkpoint || next === undefined) return checkpoint ? ids.length : 1;
  const index = ids.indexOf(next);
  return index >= 0 ? index + 1 : ids.length;
}

/** Records the crash in the ledger (for the morning report) and logs `RESUMED run=<id> from step n/m (...)`. */
function recordResume(ctx: RunContext, ids: readonly string[], checkpoint: AgentWorkflowCheckpoint | null, at: Date): void {
  const data = ctx.ledger.get();
  const step = resumeStep(ids, checkpoint);
  const live = inFlightIssue(data);
  const state = live?.record.state ?? "between issues";
  const issueKey = live?.pick.issue.key ?? null;
  ctx.ledger.update((l) => {
    l.resumes.push({ at: at.toISOString(), issueKey, state, step, total: ids.length });
  });
  ctx.logger.log({
    agent: "Orchestrator",
    step: "resume",
    outcome: "ok",
    message: `RESUMED run=${data.runId} from step ${step}/${ids.length} (issue ${issueKey ?? "none"}, state ${state})`,
    ...(issueKey ? { issueKey } : {}),
  });
}

async function runWorkflow(deps: OrchestratorDeps, ctx: RunContext, crew: Crew, resumed: boolean, omegaRunsDir: string): Promise<void> {
  const { ledger, logger } = ctx;
  const now = deps.now ?? (() => new Date());
  const data = ledger.get();
  const ids = crew.nodeIds(data.slots);
  const cpFile = checkpointPath(omegaRunsDir, data.runId);
  const checkpoint = readJsonFile<AgentWorkflowCheckpoint>(cpFile);

  if (resumed) recordResume(ctx, ids, checkpoint, now());

  if (checkpoint?.phase === "finished") {
    await crew.handlers.report();
    return;
  }

  const runner = crew.createRunner((event) => {
    if (event.kind === "workflow.checkpointed") writeJsonAtomic(cpFile, event.checkpoint);
  });
  const workflow = crew.workflow(data.slots, deps.scoutBackoffMs);
  logger.log({
    agent: "Orchestrator",
    step: "workflow",
    outcome: "info",
    message: `${checkpoint ? "resuming" : "starting"} the Omega workflow (${ids.length} nodes, ${data.slots} issue slot(s))`,
  });
  try {
    const out = checkpoint
      ? await runner.resume(workflow, { input: checkpoint.state.input as never }, { checkpoint })
      : await runner.run(workflow, { input: { runId: data.runId } });
    if (out.status !== "succeeded") {
        const why = out.statusReason ? ": " + out.statusReason : "";
      throw new Error(`workflow ${out.status}${why}`);
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    ledger.update((l) => {
      l.workflowError = reason;
      l.status = "failed";
    });
    logger.log({ agent: "Orchestrator", step: "workflow", outcome: "error", message: `the workflow stopped: ${reason}` });
  }
}

async function watchUntilDeadline(deps: OrchestratorDeps, ctx: RunContext, crew: Crew): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = Date.parse(ctx.ledger.get().watchUntil);
  const log = ctx.logger;
  if (deps.noWatch) {
    log.log({ agent: "Orchestrator", step: "watch", outcome: "info", message: "watch mode skipped (--no-watch)" });
    return;
  }
  if (now().getTime() >= until) {
    log.log({ agent: "Orchestrator", step: "watch", outcome: "info", message: `watch deadline ${ctx.ledger.get().watchUntil} has passed` });
    return;
  }
  log.log({
    agent: "Orchestrator",
    step: "watch",
    outcome: "info",
    message: `queue finished; watching until ${ctx.ledger.get().watchUntil}, checking every ${Math.round((deps.watchIntervalMs ?? 1_800_000) / 60_000)} min`,
  });
  while (now().getTime() < until) {
    await sleep(Math.min(deps.watchIntervalMs ?? 1_800_000, until - now().getTime()));
    log.log({ agent: "Orchestrator", step: "watch", outcome: "info", message: await crew.watchTick() });
  }
}

export async function runNight(deps: OrchestratorDeps): Promise<RunSummary> {
  const now = deps.now ?? (() => new Date());
  const omegaRunsDir = join(deps.rootDir, ".omega", "runs");
  const lock = acquireLock(join(deps.rootDir, ".omega", "night-run.lock"), deps.pid ?? process.pid, deps.isAlive ?? isPidAlive);
  try {
    const unfinished = findUnfinishedRun(omegaRunsDir);
    const resumed = unfinished !== null;
    const { env } = deps.config;
    let data: Ledger;
    if (unfinished) {
      data = unfinished;
    } else {
      const started = now();
      const runId = runIdFor(started);
      data = newLedger({
        runId,
        logDir: join(env.runLogDir, runId),
        targetRepo: env.targetRepo,
        startedAt: started.toISOString(),
        watchUntil: nextOccurrence(started, env.runUntil.hour, env.runUntil.minute).toISOString(),
        slots: env.maxFixesPerNight,
      });
    }
    const store = createLedgerStore(ledgerPath(omegaRunsDir, data.runId), data);
    const logDirAbs = join(deps.rootDir, data.logDir);
    const logger = createRunLogger({ dir: logDirAbs, now, ...(deps.echo ? { echo: deps.echo } : {}) });
    const writeReport = () => {
      const endedAt = store.get().endedAt ?? now().toISOString();
      const text = renderMorningReport(deps.reportTemplate, store.get(), { endedAt, ruleTiers: deps.config.ruleTiers });
      deps.writeText(join(logDirAbs, "morning-report.md"), text);
    };
    const ctx: RunContext = { runId: data.runId, ledger: store, logger, writeReport };
    const crew = deps.makeCrew(ctx);

    logger.log({
      agent: "Orchestrator",
      step: "start",
      outcome: "info",
      message: `${resumed ? "continuing" : "starting"} run ${data.runId} on ${data.targetRepo}: up to ${data.slots} fix(es), watch until ${data.watchUntil}${deps.noWatch ? " (watch disabled)" : ""}; logs in ${relative(deps.rootDir, logDirAbs)}`,
    });
    const stopHeartbeat = startHeartbeat({ logger, intervalMs: deps.heartbeatMs ?? 600_000, describe: () => describeProgress(store.get()) });
    try {
      if (!store.get().workflowDone && store.get().status === "running") {
        await runWorkflow(deps, ctx, crew, resumed, omegaRunsDir);
      } else if (resumed && store.get().status === "running") {
        const total = crew.nodeIds(store.get().slots).length;
        store.update((l) => {
          l.resumes.push({ at: now().toISOString(), issueKey: null, state: "watching", step: total, total });
        });
        logger.log({ agent: "Orchestrator", step: "resume", outcome: "ok", message: `RESUMED run=${data.runId} from step ${total}/${total} (watch mode)` });
      }
      if (store.get().status === "running") await watchUntilDeadline(deps, ctx, crew);
      const mainGate = await crew.checkMainGate();
      store.update((l) => {
        l.endedAt = now().toISOString();
        if (l.status === "running") l.status = "complete";
      });
      writeReport();
      logger.log({
        agent: "Reporter",
        step: "report",
        outcome: store.get().status === "complete" ? "ok" : "error",
        message: `run ${store.get().status}; main gate ${mainGate}; ${describeProgress(store.get())}`,
      });
    } finally {
      stopHeartbeat();
    }
    return { runId: data.runId, resumed, status: store.get().status, logDir: logDirAbs, ledger: store.get() };
  } finally {
    lock.release();
  }
}
