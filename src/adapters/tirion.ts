// Tirion headless runner (the Fixer's only model access). Exec, sleep and fs are injected.
//
// Retry policy (docs 09 §0): exit code 75, or any failure whose output contains
// "Claude Code stopped before it answered", is a provider drop. Retry up to `maxRetries` times
// (default 2) in a FRESH session (scripts/tstep.sh learned that resuming a broken session keeps failing).
// A provider drop is never reported as a failed fix: after the retries it is `provider_unavailable`.
import { readFile, rm } from "node:fs/promises";
import { type Exec, type ExecResult } from "./exec.ts";

export const PROVIDER_DROP_MESSAGE = /Claude Code stopped before it answered/i;
export const EXIT_PROVIDER_LOST = 75;

export type TirionStatus = "done" | "failed" | "timeout" | "provider_unavailable";

export interface TirionRunOptions {
  exec: Exec;
  /** Absolute path of the prompt file (passed as `--prompt @file`). */
  promptFile: string;
  /** The workspace clone (`--cd`). */
  cwd: string;
  /** Absolute path for `--result-file`. */
  resultFile: string;
  timeoutSeconds: number;
  maxModelRequests: number;
  providerProfile?: string;
  /** Retries after the first attempt. Default 2. */
  maxRetries?: number;
  /** Delay before retry n (1-based) is backoffMs * 2^(n-1). Default 30s. */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Called before each retry, e.g. to log it and reset the working tree. */
  onRetry?: (info: { attempt: number; reason: string; delayMs: number }) => void | Promise<void>;
  /** Environment of the parent, from which the child's minimal env is built. Defaults to process.env. */
  parentEnv?: Readonly<Record<string, string | undefined>>;
  fs?: { readFile: (path: string) => Promise<string>; rm: (path: string) => Promise<void> };
}

export interface TirionResult {
  status: TirionStatus;
  exitCode: number;
  /** Number of times tirion was started (1 = no retry). */
  attempts: number;
  outcomeStatus?: string;
  finalText?: string;
  detail: string;
}

export function buildTirionArgs(o: Pick<TirionRunOptions, "promptFile" | "cwd" | "resultFile" | "timeoutSeconds" | "maxModelRequests" | "providerProfile">): string[] {
  const args = [
    "--prompt",
    `@${o.promptFile}`,
    "--cd",
    o.cwd,
    "--mode",
    "build",
    "--access",
    "workspace",
    "--prompt-permission-mode",
    "fail-on-ask",
  ];
  if (o.providerProfile) args.push("--build-provider-profile", o.providerProfile);
  args.push(
    "--format",
    "result-json",
    "--result-file",
    o.resultFile,
    "--timeout",
    String(o.timeoutSeconds),
    "--max-model-requests",
    String(o.maxModelRequests),
    "--quiet",
  );
  return args;
}

/**
 * The child gets PATH, HOME (the REAL one: Tirion needs ~/.tirion and the Claude login) and a few
 * harmless variables. SONAR_TOKEN, GITHUB_TOKEN and everything else are withheld.
 */
export function tirionEnv(parent: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const allowed = ["PATH", "HOME", "TMPDIR", "USER", "LOGNAME", "LANG", "LC_ALL", "SHELL", "TERM"];
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) {
    if (v !== undefined && (allowed.includes(k) || k.startsWith("TIRION_"))) env[k] = v;
  }
  return env;
}

export function isProviderDrop(exitCode: number, text: string): boolean {
  if (exitCode === EXIT_PROVIDER_LOST) return true;
  return exitCode !== 0 && PROVIDER_DROP_MESSAGE.test(text);
}

export interface FinalMessage {
  kind: "fixed" | "skipped" | "unknown";
  summary: string;
}

/** Parses the Fixer prompt's `FIXED: ...` / `SKIPPED: ...` final line. */
export function parseFinalMessage(text: string | undefined): FinalMessage {
  for (const line of (text ?? "").split("\n")) {
    const trimmed = line.trimStart();
    const upper = trimmed.toUpperCase();
    for (const [prefix, kind] of [["FIXED:", "fixed"], ["SKIPPED:", "skipped"]] as const) {
      if (upper.startsWith(prefix)) return { kind, summary: trimmed.slice(prefix.length).trim() };
    }
  }
  return { kind: "unknown", summary: (text ?? "").trim().slice(0, 300) };
}

interface ResultFile {
  outcomeStatus?: string;
  finalText?: string;
  raw: string;
}

async function readResult(path: string, read: (p: string) => Promise<string>): Promise<ResultFile> {
  let raw: string;
  try {
    raw = await read(path);
  } catch {
    return { raw: "" };
  }
  try {
    const json = JSON.parse(raw) as { outcome?: { status?: unknown }; final_text?: unknown };
    const result: ResultFile = { raw };
    if (typeof json.outcome?.status === "string") result.outcomeStatus = json.outcome.status;
    if (typeof json.final_text === "string") result.finalText = json.final_text;
    return result;
  } catch {
    return { raw };
  }
}

export async function runTirion(options: TirionRunOptions): Promise<TirionResult> {
  const maxRetries = options.maxRetries ?? 2;
  const backoffMs = options.backoffMs ?? 30_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const fs = options.fs ?? { readFile: (p: string) => readFile(p, "utf8"), rm: (p: string) => rm(p, { force: true }) };
  const args = buildTirionArgs(options);
  const env = tirionEnv(options.parentEnv ?? process.env);
  // Safety net on top of tirion's own --timeout.
  const execTimeoutMs = (options.timeoutSeconds + 120) * 1000;

  let attempts = 0;
  for (;;) {
    attempts++;
    await fs.rm(options.resultFile); // never read a stale result from an earlier attempt
    // Empty stdin: Tirion prepends piped stdin to the prompt.
    const exec = await options.exec("tirion", args, { cwd: options.cwd, env, input: "", timeoutMs: execTimeoutMs });
    const result = await readResult(options.resultFile, fs.readFile);
    const base = { exitCode: exec.code, attempts, ...pick(result) };

    if (exec.code === 0) return { ...base, status: "done", detail: "tirion finished" };
    if (exec.timedOut || exec.code === 130 || exec.code === 143) {
      return { ...base, status: "timeout", detail: `tirion timed out or was cancelled (exit ${exec.code})` };
    }
    const text = `${exec.stdout}\n${exec.stderr}\n${result.raw}`;
    if (!isProviderDrop(exec.code, text)) {
      return { ...base, status: "failed", detail: failureDetail(exec) };
    }
    const reason = exec.code === EXIT_PROVIDER_LOST ? "exit 75 (provider connection lost)" : "Claude Code stopped before it answered";
    if (attempts > maxRetries) {
      return { ...base, status: "provider_unavailable", detail: `${reason}; gave up after ${attempts} attempts` };
    }
    const delayMs = backoffMs * 2 ** (attempts - 1);
    await options.onRetry?.({ attempt: attempts, reason, delayMs });
    await sleep(delayMs);
  }
}

function failureDetail(exec: ExecResult): string {
  const tail = (exec.stderr || exec.stdout).trim().slice(-300);
  const hint = exec.code === 2 ? " (bad command)" : "";
  const suffix = tail ? `: ${tail}` : "";
  return `tirion exited ${exec.code}${hint}${suffix}`;
}

function pick(r: ResultFile): Pick<TirionResult, "outcomeStatus" | "finalText"> {
  const out: Pick<TirionResult, "outcomeStatus" | "finalText"> = {};
  if (r.outcomeStatus !== undefined) out.outcomeStatus = r.outcomeStatus;
  if (r.finalText !== undefined) out.finalText = r.finalText;
  return out;
}
