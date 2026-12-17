// git CLI wrapper for the workspace clone. Exec is injected. Every method is safe to repeat.
import { commitMarker } from "../domain/naming.ts";
import { type Exec, type ExecResult, ensureOk } from "./exec.ts";

export interface GitOptions {
  exec: Exec;
  /** The workspace clone. */
  cwd: string;
  /** Author/committer for harness commits. Falls back to the clone's own git config. */
  identity?: { name: string; email: string };
  timeoutMs?: number;
}

export interface ChangedFile {
  path: string;
  /** Two-letter `git status --porcelain` code, e.g. " M", "??", "A ". */
  status: string;
}

/** Commit message for a fix. The subject starts with the marker that findIssueCommit greps for. */
export function buildCommitMessage(args: { issueKey: string; ruleKey: string; summary?: string }): string {
  const subject = `${commitMarker(args.issueKey)}: fix ${args.ruleKey}`;
  const body = [args.summary?.trim(), `Night-Crew-Issue: ${args.issueKey}`, `Night-Crew-Rule: ${args.ruleKey}`]
    .filter(Boolean)
    .join("\n\n");
  return `${subject}\n\n${body}`;
}

/** Parses `git status --porcelain=v1 -z` output. */
export function parsePorcelainZ(out: string): ChangedFile[] {
  const entries = out.split("\0").filter((e) => e.length > 0);
  const files: ChangedFile[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? "";
    const status = entry.slice(0, 2);
    files.push({ path: entry.slice(3), status });
    if (status.startsWith("R") || status.startsWith("C")) i++; // the next entry is the original path
  }
  return files;
}

export function createGit(options: GitOptions) {
  const { exec, cwd } = options;
  const identityArgs = options.identity
    ? ["-c", `user.name=${options.identity.name}`, "-c", `user.email=${options.identity.email}`]
    : [];

  function raw(args: readonly string[]): Promise<ExecResult> {
    return exec("git", [...identityArgs, ...args], { cwd, timeoutMs: options.timeoutMs ?? 120_000 });
  }

  async function run(args: readonly string[]): Promise<string> {
    return ensureOk(await raw(args), `git ${args[0]}`, `git ${args.join(" ")}`).stdout;
  }

  async function currentBranch(): Promise<string> {
    return (await run(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  }

  async function headSha(): Promise<string> {
    return (await run(["rev-parse", "HEAD"])).trim();
  }

  async function branchExists(branch: string): Promise<boolean> {
    return (await raw(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
  }

  /** Switches to `branch`, creating it from `startPoint` when it does not exist yet. */
  async function checkoutBranch(branch: string, startPoint?: string): Promise<void> {
    if (await branchExists(branch)) await run(["checkout", branch]);
    else await run(["checkout", "-b", branch, ...(startPoint ? [startPoint] : [])]);
  }

  /** Idempotency probe: the sha of this issue's harness commit on `branch` (ahead of `baseRef`), or null. */
  async function findIssueCommit(args: { branch: string; baseRef: string; issueKey: string }): Promise<string | null> {
    if (!(await branchExists(args.branch))) return null;
    const out = await run([
      "log",
      `${args.baseRef}..${args.branch}`,
      "--format=%H",
      "--fixed-strings",
      `--grep=${commitMarker(args.issueKey)}:`,
      "-n",
      "1",
    ]);
    return out.trim() || null;
  }

  /** Uncommitted changes, untracked files included. */
  async function changedFiles(): Promise<ChangedFile[]> {
    return parsePorcelainZ(await run(["status", "--porcelain=v1", "-z", "--untracked-files=all"]));
  }

  /** Files that differ between `baseRef` and HEAD (the fix commit). */
  async function filesChangedSince(baseRef: string): Promise<string[]> {
    const out = await run(["diff", "--name-only", "-z", baseRef, "HEAD"]);
    return out.split("\0").filter((p) => p.length > 0);
  }

  /** Stages everything and commits. Returns the new sha. */
  async function commitAll(message: string): Promise<string> {
    await run(["add", "-A"]);
    await run(["commit", "-m", message]);
    return headSha();
  }

  /** Stages and commits exactly `paths` (anything else in the tree, e.g. an install's lockfile churn, stays out). */
  async function commitPaths(message: string, paths: readonly string[]): Promise<string> {
    await run(["add", "-A", "--", ...paths]);
    await run(["commit", "-m", message, "--", ...paths]);
    return headSha();
  }

  async function push(branch: string): Promise<void> {
    await run(["push", "--set-upstream", "origin", branch]);
  }

  /** The sha of `branch` on origin, or null. */
  async function remoteBranchSha(branch: string): Promise<string | null> {
    const out = await run(["ls-remote", "--heads", "origin", `refs/heads/${branch}`]);
    const first = out.trim().split("\n")[0] ?? "";
    return first ? (first.split(/\s+/)[0] ?? null) : null;
  }

  /** Throws away the working tree changes, including untracked files (but keeps an untracked node_modules, so installs stay cached). */
  async function discardChanges(): Promise<void> {
    await run(["reset", "--hard"]);
    await run(["clean", "-fd", "-e", "node_modules"]);
  }

  /** File content at `ref`, or null when the file does not exist there. */
  async function show(ref: string, path: string): Promise<string | null> {
    const result = await raw(["show", `${ref}:${path}`]);
    return result.code === 0 ? result.stdout : null;
  }

  async function fetchOrigin(): Promise<void> {
    await run(["fetch", "origin", "--prune"]);
  }

  return {
    currentBranch,
    headSha,
    branchExists,
    checkoutBranch,
    findIssueCommit,
    changedFiles,
    filesChangedSince,
    commitAll,
    commitPaths,
    push,
    remoteBranchSha,
    discardChanges,
    show,
    fetchOrigin,
  };
}

export type GitClient = ReturnType<typeof createGit>;

/** Clones `url` into `dir` unless `dir` already is a clone. */
export async function cloneIfMissing(args: {
  exec: Exec;
  url: string;
  dir: string;
  exists: (path: string) => boolean;
}): Promise<boolean> {
  if (args.exists(`${args.dir}/.git`)) return false;
  ensureOk(await args.exec("git", ["clone", args.url, args.dir], { timeoutMs: 600_000 }), "git clone");
  return true;
}
