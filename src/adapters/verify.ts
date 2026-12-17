// Verifies a fix before it is committed, per config/verify.json.
//
// The package is the nearest folder with a package.json above the changed file. Without an override,
// the FIRST command that exists is used: the 'test' script (unless it is npm's default placeholder),
// then `npx tsc --noEmit` (tsconfig.json present), then the 'build' script, then the 'lint' script.
// If none exists, `node --check <file>` runs on each changed .js/.mjs/.cjs file.
// Dockerfile-only changes get no command: SonarQube's re-analysis is their check.
import { posix } from "node:path";
import type { VerifyConfig } from "../config.ts";
import type { Exec } from "./exec.ts";

export interface VerifyFs {
  exists: (path: string) => boolean;
  readFile: (path: string) => string;
}

export interface VerifyStep {
  command: string;
  code: number;
  outputTail: string;
}

export interface VerifyResult {
  status: "passed" | "failed" | "skipped";
  reason: string;
  steps: VerifyStep[];
}

export interface VerifierOptions {
  exec: Exec;
  fs: VerifyFs;
  config: VerifyConfig;
  /** Absolute path of the workspace clone. */
  repoDir: string;
  env?: Readonly<Record<string, string | undefined>>;
}

const NPM_PLACEHOLDER_TEST = /no test specified/i;
const NODE_CHECKABLE = /\.(?:js|mjs|cjs)$/i;

export function isDockerFile(path: string): boolean {
  const base = posix.basename(path);
  return /^dockerfile(\..+)?$/i.test(base) || /\.dockerfile$/i.test(base) || base === ".dockerignore";
}

/** Splits a command line on whitespace, honouring simple single and double quotes. No shell is involved. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

/** Nearest directory (repo-relative, '.' for the root) containing a package.json above `file`, or null. */
export function findPackageDir(file: string, repoDir: string, exists: (p: string) => boolean): string | null {
  let dir = posix.dirname(file);
  for (;;) {
    if (exists(posix.join(repoDir, dir, "package.json"))) return dir;
    if (dir === "." || dir === "/" || dir === "") return null;
    dir = posix.dirname(dir);
  }
}

function tail(text: string): string {
  return text.trim().slice(-800);
}

export function createVerifier(options: VerifierOptions) {
  const { exec, fs, config, repoDir } = options;
  const installs = new Map<string, Promise<VerifyStep | null>>();
  const timeoutMs = config.timeoutSeconds * 1000;

  async function run(command: string, dir: string): Promise<VerifyStep> {
    const [program, ...args] = splitCommand(command);
    if (!program) return { command, code: 2, outputTail: "empty command" };
    const result = await exec(program, args, { cwd: posix.join(repoDir, dir), env: options.env, timeoutMs });
    const timedOut = result.timedOut ? "\n(timed out)" : "";
    return { command, code: result.code, outputTail: tail(`${result.stdout}\n${result.stderr}${timedOut}`) };
  }

  /** `npm ci`, falling back to `npm install`. Once per package per verifier instance (cached). Returns the failing step, if any. */
  function install(dir: string): Promise<VerifyStep | null> {
    let pending = installs.get(dir);
    if (!pending) {
      pending = (async () => {
        const first = await run(config.install, dir);
        if (first.code === 0) return null;
        const second = await run(config.installFallback, dir);
        return second.code === 0 ? null : second;
      })();
      installs.set(dir, pending);
    }
    return pending;
  }

  /** The commands to run for a package, or null when nothing applies. */
  function commandsFor(dir: string, files: readonly string[]): { commands: string[]; needsInstall: boolean } | null {
    const override = config.overrides[dir];
    if (override) return { commands: override, needsInstall: true };

    const pkgPath = posix.join(repoDir, dir, "package.json");
    let scripts: Record<string, unknown> = {};
    try {
      const pkg = JSON.parse(fs.readFile(pkgPath)) as { scripts?: Record<string, unknown> };
      scripts = pkg.scripts ?? {};
    } catch {
      // unreadable package.json: fall through to the node --check fallback
    }
    const test = scripts["test"];
    if (typeof test === "string" && !NPM_PLACEHOLDER_TEST.test(test)) return { commands: ["npm test"], needsInstall: true };
    if (fs.exists(posix.join(repoDir, dir, "tsconfig.json"))) return { commands: ["npx tsc --noEmit"], needsInstall: true };
    if (typeof scripts["build"] === "string") return { commands: ["npm run build"], needsInstall: true };
    if (typeof scripts["lint"] === "string") return { commands: ["npm run lint"], needsInstall: true };

    const checkable = files.filter((f) => NODE_CHECKABLE.test(f));
    if (checkable.length === 0) return null;
    // `node --check` takes one file per call; paths are relative to the package directory.
    return {
      commands: checkable.map((f) => `node --check ${posix.relative(dir, f)}`),
      needsInstall: false,
    };
  }

  /** Installs (if needed) and runs one package's commands, appending to `steps`. */
  async function verifyPackage(
    dir: string,
    plan: { commands: string[]; needsInstall: boolean },
    steps: VerifyStep[],
  ): Promise<{ ran: number; failure?: string }> {
    if (plan.needsInstall) {
      const failed = await install(dir);
      if (failed) {
        steps.push(failed);
        return { ran: 0, failure: `dependency install failed in ${dir}` };
      }
    }
    let ran = 0;
    for (const command of plan.commands) {
      const step = await run(command, dir);
      steps.push(step);
      ran++;
      if (step.code !== 0) return { ran, failure: `'${command}' failed in ${dir} (exit ${step.code})` };
    }
    return { ran };
  }

  /** `changedFiles` are repo-relative POSIX paths. */
  async function verify(changedFiles: readonly string[]): Promise<VerifyResult> {
    const files = changedFiles.filter((f) => !isDockerFile(f));
    if (files.length === 0) {
      return { status: "skipped", reason: "Dockerfile-only change: SonarQube re-analysis is the check", steps: [] };
    }

    const byPackage = new Map<string, string[]>();
    for (const f of files) {
      const dir = findPackageDir(f, repoDir, fs.exists) ?? ".";
      byPackage.set(dir, [...(byPackage.get(dir) ?? []), f]);
    }

    const steps: VerifyStep[] = [];
    let ran = 0;
    for (const [dir, pkgFiles] of [...byPackage].sort(([a], [b]) => a.localeCompare(b))) {
      const plan = commandsFor(dir, pkgFiles);
      if (!plan) continue;
      const outcome = await verifyPackage(dir, plan, steps);
      ran += outcome.ran;
      if (outcome.failure) return { status: "failed", reason: outcome.failure, steps };
    }
    if (ran === 0) return { status: "skipped", reason: "no verification command applies to the changed files", steps };
    return { status: "passed", reason: `${ran} verification command(s) passed`, steps };
  }

  return { verify, findPackageDir: (file: string) => findPackageDir(file, repoDir, fs.exists) };
}

export type Verifier = ReturnType<typeof createVerifier>;
