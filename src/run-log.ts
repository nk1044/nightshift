// Run log: runs/<ISO>/run.log (human readable) and events.jsonl (machine readable).
// Every line carries an ISO timestamp, agent name, step and outcome. Append-only: nothing is ever rewritten.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export type AgentName = "Scout" | "Fixer" | "Gatekeeper" | "Reporter" | "Orchestrator";
export type Outcome = "ok" | "info" | "warn" | "error";

export interface LogEntry {
  agent: AgentName;
  step: string;
  outcome: Outcome;
  message: string;
  issueKey?: string;
  data?: Record<string, unknown>;
}

export interface RunLogger {
  readonly dir: string;
  log(entry: LogEntry): void;
}

export interface RunLoggerOptions {
  dir: string;
  now?: () => Date;
  /** Also print each human-readable line (the CLI passes console.log). */
  echo?: (line: string) => void;
}

export function formatLine(at: string, entry: LogEntry): string {
  const issue = entry.issueKey ? ` issue=${entry.issueKey}` : "";
  return `${at} [${entry.agent}] step=${entry.step}${issue} outcome=${entry.outcome} :: ${entry.message}`;
}

export function createRunLogger(options: RunLoggerOptions): RunLogger {
  const now = options.now ?? (() => new Date());
  mkdirSync(options.dir, { recursive: true });
  const logFile = join(options.dir, "run.log");
  const eventsFile = join(options.dir, "events.jsonl");
  return {
    dir: options.dir,
    log(entry) {
      const at = now().toISOString();
      const line = formatLine(at, entry);
      appendFileSync(logFile, `${line}\n`);
      appendFileSync(eventsFile, `${JSON.stringify({ at, ...entry })}\n`);
      options.echo?.(line);
    },
  };
}

export interface HeartbeatOptions {
  logger: RunLogger;
  intervalMs: number;
  /** One-line description of where the run is. */
  describe: () => string;
  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}

/** Logs a heartbeat every `intervalMs` (10 minutes in production). Returns a function that stops it. */
export function startHeartbeat(options: HeartbeatOptions): () => void {
  const setTimer =
    options.setIntervalFn ??
    ((fn: () => void, ms: number) => {
      const handle = setInterval(fn, ms);
      handle.unref();
      return handle;
    });
  const clearTimer = options.clearIntervalFn ?? ((h: unknown) => clearInterval(h as NodeJS.Timeout));
  const handle = setTimer(() => {
    options.logger.log({ agent: "Orchestrator", step: "heartbeat", outcome: "info", message: options.describe() });
  }, options.intervalMs);
  return () => clearTimer(handle);
}
