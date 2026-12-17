// SonarQube Cloud REST client. `fetch` is injected. Auth is a Bearer token.
import { parseEffortMinutes } from "../domain/scout-filter.ts";
import type { SonarIssue } from "../domain/types.ts";

export class SonarApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number) {
    super(message);
    this.name = "SonarApiError";
    this.status = status;
    this.retryable = status === 429 || status >= 500;
  }
}

export interface SonarClientOptions {
  host: string;
  token: string;
  organization: string;
  projectKey: string;
  fetch?: typeof fetch;
}

export interface SearchIssuesOptions {
  rules?: readonly string[];
  types?: readonly string[];
  /** Look up specific issues by key (used to confirm a merged fix is gone). */
  issueKeys?: readonly string[];
  pullRequest?: number;
  branch?: string;
  pageSize?: number;
}

export interface SonarRule {
  key: string;
  name: string;
  /** Plain-text rendering of the rule description, for the Tirion prompt. */
  description: string;
}

export interface QualityGateStatus {
  status: string;
  conditions: { metricKey: string; status: string; actualValue?: string }[];
}

export interface SonarPullRequest {
  key: string;
  branch?: string;
  status?: { qualityGateStatus?: string };
}

const MAX_PAGES = 100; // SonarQube caps results at 10,000 (page * pageSize)

function asRecord(v: unknown, where: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new SonarApiError(`${where}: unexpected response shape`, 0);
  return v as Record<string, unknown>;
}

function str(v: unknown, where: string): string {
  if (typeof v !== "string") throw new SonarApiError(`${where}: expected a string`, 0);
  return v;
}

/** Component key `<project>:<path>` → `<path>`. A project-level issue (no colon) has no path. */
export function componentPath(component: string): string {
  const idx = component.indexOf(":");
  return idx === -1 ? "" : component.slice(idx + 1);
}

export function normalizeIssue(raw: unknown): SonarIssue {
  const r = asRecord(raw, "issue");
  const effort = typeof r["effort"] === "string" ? r["effort"] : undefined;
  const component = str(r["component"], "issue.component");
  const issue: SonarIssue = {
    key: str(r["key"], "issue.key"),
    rule: str(r["rule"], "issue.rule"),
    severity: typeof r["severity"] === "string" ? r["severity"] : "UNKNOWN",
    type: typeof r["type"] === "string" ? r["type"] : "UNKNOWN",
    status: typeof r["status"] === "string" ? r["status"] : "UNKNOWN",
    component,
    filePath: componentPath(component),
    message: typeof r["message"] === "string" ? r["message"] : "",
    effortMinutes: parseEffortMinutes(effort),
  };
  if (typeof r["line"] === "number") issue.line = r["line"];
  if (effort !== undefined) issue.effort = effort;
  return issue;
}

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " ", "&amp;": "&" };

/** Removes `<...>` tags in a single linear pass (a `<` with no closing `>` is kept as text). */
function stripTags(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf("<", i);
    if (open === -1) break;
    const close = html.indexOf(">", open + 1);
    if (close === -1) break;
    out += html.slice(i, open);
    i = close + 1;
  }
  return out + html.slice(i);
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

/** Small HTML → text conversion for SonarQube rule descriptions. */
export function htmlToText(html: string): string {
  const marked = html
    .replace(/<\s*(pre|code)[^>]*>/gi, (_m, tag: string) => (tag.toLowerCase() === "pre" ? "\n```\n" : "`"))
    .replace(/<\/\s*pre\s*>/gi, "\n```\n")
    .replace(/<\/\s*code\s*>/gi, "`")
    .replace(/<\s*li[^>]*>/gi, "\n- ")
    .replace(/<\s*h[1-6][^>]*>/gi, "\n\n## ")
    .replace(/<\s*(br|\/p|\/h[1-6]|\/ul|\/ol)\s*\/?>/gi, "\n");
  return stripTags(marked)
    .replace(/&(?:lt|gt|quot|#39|nbsp|amp);/g, (e) => ENTITIES[e] ?? e)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function totalOf(paging: Record<string, unknown>, body: Record<string, unknown>, fallback: number): number {
  if (typeof paging["total"] === "number") return paging["total"];
  if (typeof body["total"] === "number") return body["total"];
  return fallback;
}

function buildIssueParams(options: SonarClientOptions, opts: SearchIssuesOptions): Record<string, string> {
  const params: Record<string, string> = {
    organization: options.organization,
    componentKeys: options.projectKey,
    ps: String(opts.pageSize ?? 100),
  };
  if (opts.issueKeys && opts.issueKeys.length > 0) params["issues"] = opts.issueKeys.join(",");
  else params["resolved"] = "false";
  if (opts.rules && opts.rules.length > 0) params["rules"] = opts.rules.join(",");
  if (opts.types && opts.types.length > 0) params["types"] = opts.types.join(",");
  if (opts.pullRequest !== undefined) params["pullRequest"] = String(opts.pullRequest);
  if (opts.branch) params["branch"] = opts.branch;
  return params;
}

export function createSonarClient(options: SonarClientOptions) {
  const doFetch = options.fetch ?? fetch;
  const base = trimTrailingSlashes(options.host);

  async function getJson(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = `${base}${path}?${new URLSearchParams(params).toString()}`;
    let res: Response;
    try {
      res = await doFetch(url, { headers: { Authorization: `Bearer ${options.token}`, Accept: "application/json" } });
    } catch (err) {
      // Network failure: reported as status 599 so it counts as retryable.
      throw new SonarApiError(`GET ${path} failed: ${err instanceof Error ? err.message : String(err)}`, 599);
    }
    if (!res.ok) {
      const body = (await res.text().catch(() => "")).slice(0, 300);
      const suffix = body ? `: ${body}` : "";
      throw new SonarApiError(`GET ${path} returned ${res.status}${suffix}`, res.status);
    }
    return asRecord(await res.json(), path);
  }

  /** All open issues on the target project (paginated), normalised. */
  async function searchIssues(opts: SearchIssuesOptions = {}): Promise<SonarIssue[]> {
    const params = buildIssueParams(options, opts);

    const issues: SonarIssue[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await getJson("/api/issues/search", { ...params, p: String(page) });
      const rawIssues = body["issues"];
      if (!Array.isArray(rawIssues)) throw new SonarApiError("/api/issues/search: missing issues array", 0);
      issues.push(...rawIssues.map(normalizeIssue));
      const paging = asRecord(body["paging"] ?? {}, "paging");
      const total = totalOf(paging, body, issues.length);
      if (rawIssues.length === 0 || issues.length >= total) break;
    }
    return issues;
  }

  async function getRule(ruleKey: string): Promise<SonarRule> {
    const body = await getJson("/api/rules/show", { organization: options.organization, key: ruleKey });
    const rule = asRecord(body["rule"], "rule");
    const html = typeof rule["htmlDesc"] === "string" ? rule["htmlDesc"] : "";
    return { key: str(rule["key"], "rule.key"), name: str(rule["name"], "rule.name"), description: htmlToText(html) };
  }

  async function listPullRequests(): Promise<SonarPullRequest[]> {
    const body = await getJson("/api/project_pull_requests/list", { project: options.projectKey });
    const prs = body["pullRequests"];
    if (!Array.isArray(prs)) throw new SonarApiError("/api/project_pull_requests/list: missing pullRequests", 0);
    return prs.map((p) => {
      const r = asRecord(p, "pullRequest");
      const pr: SonarPullRequest = { key: str(r["key"], "pullRequest.key") };
      if (typeof r["branch"] === "string") pr.branch = r["branch"];
      if (typeof r["status"] === "object" && r["status"] !== null) pr.status = r["status"] as SonarPullRequest["status"];
      return pr;
    });
  }

  /** Quality gate of the main branch, or of a PR when `pullRequest` is given. */
  async function getQualityGate(opts: { pullRequest?: number } = {}): Promise<QualityGateStatus> {
    const params: Record<string, string> = { projectKey: options.projectKey };
    if (opts.pullRequest !== undefined) params["pullRequest"] = String(opts.pullRequest);
    const body = await getJson("/api/qualitygates/project_status", params);
    const ps = asRecord(body["projectStatus"], "projectStatus");
    const conditions = Array.isArray(ps["conditions"]) ? ps["conditions"] : [];
    return {
      status: str(ps["status"], "projectStatus.status"),
      conditions: conditions.map((c) => {
        const r = asRecord(c, "condition");
        const cond: QualityGateStatus["conditions"][number] = {
          metricKey: str(r["metricKey"], "condition.metricKey"),
          status: str(r["status"], "condition.status"),
        };
        if (typeof r["actualValue"] === "string") cond.actualValue = r["actualValue"];
        return cond;
      }),
    };
  }

  return { searchIssues, getRule, listPullRequests, getQualityGate };
}

export type SonarClient = ReturnType<typeof createSonarClient>;
