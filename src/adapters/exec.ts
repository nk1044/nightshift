// Process execution seam. Every adapter takes an `Exec` so tests can inject a fake.
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";

export interface ExecOptions {
  cwd?: string;
  /** Full replacement environment for the child. Defaults to process.env. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Written to stdin, then stdin is closed. Without it, stdin is closed immediately (never inherited). */
  input?: string;
  timeoutMs?: number;
}

export interface ExecResult {
  /** Exit code. 127 when the program could not be started; 128+signal when killed by a signal. */
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type Exec = (command: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

export class CommandError extends Error {
  readonly command: string;
  readonly result: ExecResult;

  constructor(description: string, command: string, result: ExecResult) {
    const detail = (result.stderr || result.stdout).trim().slice(-500);
    const suffix = detail ? `: ${detail}` : "";
    super(`${description} failed (exit ${result.code})${suffix}`);
    this.name = "CommandError";
    this.command = command;
    this.result = result;
  }
}

/** Throws CommandError unless the command exited 0. */
export function ensureOk(result: ExecResult, description: string, command = description): ExecResult {
  if (result.code !== 0) throw new CommandError(description, command, result);
  return result;
}

const MAX_CAPTURE = 2_000_000;
const KILL_GRACE_MS = 5_000;

function appendCapped(current: string, chunk: Buffer): string {
  const next = current + chunk.toString("utf8");
  return next.length > MAX_CAPTURE ? next.slice(-MAX_CAPTURE / 2) : next;
}

/** Real exec: no shell, args passed as an array. Never rejects; a spawn failure is reported as exit 127. */
export const defaultExec: Exec = (command, args, options = {}) =>
  new Promise<ExecResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };

    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: (options.env ?? process.env) as NodeJS.ProcessEnv,
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let killTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
        killTimer.unref();
      },
      options.timeoutMs ?? 2 ** 31 - 1,
    );
    child.stdout?.on("data", (c: Buffer) => (stdout = appendCapped(stdout, c)));
    child.stderr?.on("data", (c: Buffer) => (stderr = appendCapped(stderr, c)));
    child.on("error", (err) => {
      stderr += `${err.message}\n`;
      finish(127);
    });
    child.on("close", (code, signal) => {
      if (killTimer) clearTimeout(killTimer);
      finish(code ?? 128 + (signal ? (osConstants.signals[signal] ?? 0) : 0));
    });
    if (options.input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined); // child may exit before reading
      child.stdin.end(options.input);
    }
  });
