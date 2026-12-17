// GitHub via the `gh` CLI. Exec is injected. The agent never touches the network directly.
import { BRANCH_PREFIX } from "../domain/naming.ts";
import { type Exec, ensureOk } from "./exec.ts";

export interface PullRequest {
  number: number;
  url: string;
  headRefName: string;
  isDraft: boolean;
  state: string;
  labels: string[];
}

export interface LabelSpec {
  name: string;
  color: string;
  description: string;
}

export interface GitHubOptions {
  exec: Exec;
  /** owner/repo */
  repo: string;
  /** Environment for gh. Defaults to process.env; GH_TOKEN is added when `token` is given. */
  env?: Readonly<Record<string, string | undefined>>;
  token?: string;
  timeoutMs?: number;
}

const PR_FIELDS = "number,url,headRefName,isDraft,state,labels";

function toPullRequest(raw: unknown): PullRequest {
  const r = raw as Record<string, unknown>;
  const labels = Array.isArray(r["labels"]) ? (r["labels"] as { name?: unknown }[]) : [];
  if (typeof r["number"] !== "number" || typeof r["url"] !== "string" || typeof r["headRefName"] !== "string") {
    throw new Error("gh returned a pull request without number, url or headRefName");
  }
  return {
    number: r["number"],
    url: r["url"],
    headRefName: r["headRefName"],
    isDraft: r["isDraft"] === true,
    state: typeof r["state"] === "string" ? r["state"] : "UNKNOWN",
    labels: labels.map((l) => l.name).filter((n): n is string => typeof n === "string"),
  };
}

export function parsePrNumber(url: string): number {
  const m = /\/pull\/(\d+)/.exec(url);
  if (!m) throw new Error(`cannot find a pull request number in '${url}'`);
  return Number(m[1]);
}

export function createGitHub(options: GitHubOptions) {
  const { exec, repo } = options;
  const env = { ...(options.env ?? process.env), ...(options.token ? { GH_TOKEN: options.token } : {}) };

  async function gh(args: string[], description: string, input?: string): Promise<string> {
    const result = await exec("gh", args, { env, input, timeoutMs: options.timeoutMs ?? 120_000 });
    return ensureOk(result, description, `gh ${args.join(" ")}`).stdout;
  }

  async function listPrs(extra: string[], description: string): Promise<PullRequest[]> {
    const out = await gh(["pr", "list", "--repo", repo, ...extra, "--limit", "200", "--json", PR_FIELDS], description);
    const parsed: unknown = JSON.parse(out || "[]");
    if (!Array.isArray(parsed)) throw new Error("gh pr list did not return a JSON array");
    return parsed.map(toPullRequest);
  }

  /** Night Crew PRs (head branch `night-crew/*`). Scout uses the open ones to avoid repeat fixes. */
  async function listNightCrewPrs(state: "open" | "all" = "open"): Promise<PullRequest[]> {
    const prs = await listPrs(["--state", state], "gh pr list");
    return prs.filter((p) => p.headRefName.startsWith(BRANCH_PREFIX));
  }

  /** The open PR for a branch, or null. Used to reuse a PR after a restart. */
  async function findOpenPrForBranch(branch: string): Promise<PullRequest | null> {
    const prs = await listPrs(["--head", branch, "--state", "open"], `gh pr list --head ${branch}`);
    return prs.find((p) => p.headRefName === branch) ?? null;
  }

  async function createPr(args: { branch: string; base: string; title: string; body: string; draft?: boolean }) {
    const cmd = ["pr", "create", "--repo", repo, "--head", args.branch, "--base", args.base, "--title", args.title, "--body", args.body];
    if (args.draft) cmd.push("--draft");
    const out = await gh(cmd, `gh pr create ${args.branch}`);
    const url = out.trim().split(/\s+/).filter((t) => t.startsWith("http")).pop() ?? "";
    return { number: parsePrNumber(url), url };
  }

  async function ensureLabels(labels: readonly LabelSpec[]): Promise<void> {
    for (const l of labels) {
      // --force: update colour and description if the label already exists (idempotent).
      await gh(
        ["label", "create", l.name, "--repo", repo, "--color", l.color, "--description", l.description, "--force"],
        `gh label create ${l.name}`,
      );
    }
  }

  async function addLabels(prNumber: number, labels: readonly string[]): Promise<void> {
    if (labels.length === 0) return;
    await gh(["pr", "edit", String(prNumber), "--repo", repo, "--add-label", labels.join(",")], `gh pr edit #${prNumber}`);
  }

  async function comment(prNumber: number, body: string): Promise<void> {
    await gh(["pr", "comment", String(prNumber), "--repo", repo, "--body-file", "-"], `gh pr comment #${prNumber}`, body);
  }

  async function markReady(prNumber: number): Promise<void> {
    await gh(["pr", "ready", String(prNumber), "--repo", repo], `gh pr ready #${prNumber}`);
  }

  async function markDraft(prNumber: number): Promise<void> {
    await gh(["pr", "ready", String(prNumber), "--repo", repo, "--undo"], `gh pr ready --undo #${prNumber}`);
  }

  async function getDefaultBranch(): Promise<string> {
    const out = await gh(["repo", "view", repo, "--json", "defaultBranchRef"], "gh repo view");
    const name = (JSON.parse(out) as { defaultBranchRef?: { name?: unknown } }).defaultBranchRef?.name;
    if (typeof name !== "string" || !name) throw new Error(`cannot determine the default branch of ${repo}`);
    return name;
  }

  return { listNightCrewPrs, findOpenPrForBranch, createPr, ensureLabels, addLabels, comment, markReady, markDraft, getDefaultBranch };
}

export type GitHubClient = ReturnType<typeof createGitHub>;
