import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SonarApiError, componentPath, createSonarClient, htmlToText, normalizeIssue } from "../src/adapters/sonar.ts";
import { fixture, jsonResponse } from "./helpers.ts";

interface Seen {
  url: URL;
  headers: Record<string, string>;
}

function client(handler: (url: URL, n: number) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return handler(url, seen.length);
  }) as typeof fetch;
  const api = createSonarClient({ host: "https://sonar.test/", token: "T0K", organization: "org", projectKey: "org_proj", fetch: fetchFn });
  return { api, seen };
}

describe("normalizeIssue", () => {
  it("keeps what Scout needs and strips the project key from the path", () => {
    const issue = normalizeIssue({
      key: "K",
      rule: "javascript:S6853",
      component: "org_proj:app/src/Login.jsx",
      line: 78,
      effort: "1h30min",
      message: "m",
      status: "OPEN",
      severity: "MAJOR",
      type: "CODE_SMELL",
    });
    assert.equal(issue.filePath, "app/src/Login.jsx");
    assert.equal(issue.line, 78);
    assert.equal(issue.effortMinutes, 90);
  });

  it("tolerates a missing line and effort, and a project-level component", () => {
    const issue = normalizeIssue({ key: "K", rule: "r", component: "org_proj" });
    assert.equal(issue.filePath, "");
    assert.equal(issue.line, undefined);
    assert.equal(issue.effort, undefined);
    assert.equal(issue.status, "UNKNOWN");
  });

  it("rejects malformed issues", () => {
    assert.throws(() => normalizeIssue(null), SonarApiError);
    assert.throws(() => normalizeIssue({ key: 1, rule: "r", component: "c" }), SonarApiError);
    assert.throws(() => normalizeIssue({ key: "k", rule: "r" }), SonarApiError);
  });

  it("componentPath only splits on the first colon", () => {
    assert.equal(componentPath("p:a/b:c.js"), "a/b:c.js");
  });
});

describe("htmlToText", () => {
  it("turns the rule description into readable text", () => {
    const text = htmlToText("<h2>Why?</h2>\n<p>Use <code>a &lt; b</code> &quot;x&quot;.</p><ul><li>one</li><li>two</li></ul><pre>x = 1;</pre>");
    assert.match(text, /## Why\?/);
    assert.match(text, /`a < b`/);
    assert.match(text, /- one\n- two/);
    assert.match(text, /```\nx = 1;\n```/);
    assert.ok(!/<\/?[a-z]/i.test(text), "no HTML tags remain");
  });
});

describe("sonar client", () => {
  it("searches issues with a Bearer token and the project filter, on the real fixture", async () => {
    const body = fixture("issues-search.json");
    const { api, seen } = client(() => jsonResponse(body));
    const issues = await api.searchIssues({ rules: ["javascript:S6853", "typescript:S6848"], types: ["CODE_SMELL"] });
    assert.equal(issues.length, 62);
    assert.equal(seen.length, 1);
    const { url, headers } = seen[0] as Seen;
    assert.equal(url.origin + url.pathname, "https://sonar.test/api/issues/search");
    assert.equal(url.searchParams.get("organization"), "org");
    assert.equal(url.searchParams.get("componentKeys"), "org_proj");
    assert.equal(url.searchParams.get("resolved"), "false");
    assert.equal(url.searchParams.get("rules"), "javascript:S6853,typescript:S6848");
    assert.equal(url.searchParams.get("types"), "CODE_SMELL");
    assert.equal(headers["Authorization"], "Bearer T0K");
  });

  it("follows pagination until total is reached", async () => {
    const mk = (k: string) => ({ key: k, rule: "r", component: "org_proj:a.js" });
    const { api, seen } = client((url) => {
      const p = url.searchParams.get("p");
      return jsonResponse({ paging: { total: 3 }, issues: p === "1" ? [mk("a"), mk("b")] : [mk("c")] });
    });
    const issues = await api.searchIssues({ pageSize: 2 });
    assert.deepEqual(issues.map((i) => i.key), ["a", "b", "c"]);
    assert.equal(seen.length, 2);
  });

  it("stops on an empty page even when total lies", async () => {
    const { api, seen } = client(() => jsonResponse({ paging: { total: 99 }, issues: [] }));
    assert.deepEqual(await api.searchIssues(), []);
    assert.equal(seen.length, 1);
  });

  it("looks issues up by key without the resolved filter, and passes pullRequest/branch", async () => {
    const { api, seen } = client(() => jsonResponse({ total: 0, issues: [] }));
    await api.searchIssues({ issueKeys: ["A", "B"], pullRequest: 4, branch: "main" });
    const url = (seen[0] as Seen).url;
    assert.equal(url.searchParams.get("issues"), "A,B");
    assert.equal(url.searchParams.get("resolved"), null);
    assert.equal(url.searchParams.get("pullRequest"), "4");
    assert.equal(url.searchParams.get("branch"), "main");
  });

  it("reads a rule description from the real fixture", async () => {
    const { api, seen } = client(() => jsonResponse(fixture("rules-show-javascript_S9383.json")));
    const rule = await api.getRule("javascript:S9383");
    assert.equal(rule.key, "javascript:S9383");
    assert.equal(rule.name, "Promises should not be left unhandled");
    assert.match(rule.description, /floating/);
    assert.ok(!/<\w+>/.test(rule.description));
    assert.equal((seen[0] as Seen).url.searchParams.get("key"), "javascript:S9383");
  });

  it("lists pull requests (the real fixture is empty)", async () => {
    const { api } = client(() => jsonResponse(fixture("pull-requests-list-empty.json")));
    assert.deepEqual(await api.listPullRequests(), []);
    const { api: api2 } = client(() => jsonResponse({ pullRequests: [{ key: "2", branch: "night-crew/x", status: { qualityGateStatus: "OK" } }] }));
    assert.deepEqual(await api2.listPullRequests(), [{ key: "2", branch: "night-crew/x", status: { qualityGateStatus: "OK" } }]);
  });

  it("reads the quality gate of main (real fixture: status NONE) and of a PR", async () => {
    const { api, seen } = client(() => jsonResponse(fixture("qualitygate-main.json")));
    const gate = await api.getQualityGate();
    assert.equal(gate.status, "NONE");
    assert.deepEqual(gate.conditions, []);
    assert.equal((seen[0] as Seen).url.searchParams.get("pullRequest"), null);

    const { api: api2, seen: seen2 } = client(() =>
      jsonResponse({ projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_violations", status: "ERROR", actualValue: "2" }] } }),
    );
    const prGate = await api2.getQualityGate({ pullRequest: 9 });
    assert.equal(prGate.status, "ERROR");
    assert.deepEqual(prGate.conditions, [{ metricKey: "new_violations", status: "ERROR", actualValue: "2" }]);
    assert.equal((seen2[0] as Seen).url.searchParams.get("pullRequest"), "9");
  });

  it("marks 429 and 5xx as retryable and other statuses as not", async () => {
    for (const [status, retryable] of [[429, true], [503, true], [401, false], [404, false]] as const) {
      const { api } = client(() => new Response("nope", { status }));
      await assert.rejects(api.searchIssues(), (err: unknown) => {
        assert.ok(err instanceof SonarApiError);
        assert.equal(err.status, status);
        assert.equal(err.retryable, retryable);
        assert.match(err.message, new RegExp(String(status)));
        return true;
      });
    }
  });

  it("turns a network failure into a retryable error", async () => {
    const api = createSonarClient({
      host: "https://sonar.test",
      token: "t",
      organization: "o",
      projectKey: "p",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await assert.rejects(api.getQualityGate(), (err: unknown) => err instanceof SonarApiError && err.retryable && /fetch failed/.test(err.message));
  });

  it("rejects unexpected response shapes", async () => {
    const { api } = client(() => jsonResponse({ nothing: true }));
    await assert.rejects(api.searchIssues(), SonarApiError);
    await assert.rejects(api.getRule("x"), SonarApiError);
    await assert.rejects(api.listPullRequests(), SonarApiError);
    await assert.rejects(api.getQualityGate(), SonarApiError);
  });
});
