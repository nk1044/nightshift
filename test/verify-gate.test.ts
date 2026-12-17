import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LocalGateError,
  PARSE_ERROR_RULE,
  countRuleHits,
  createLocalGate,
  isLintable,
  relevantRuleIds,
} from "../src/adapters/local-gate.ts";
import { createVerifier, findPackageDir, isDockerFile, splitCommand } from "../src/adapters/verify.ts";
import { parseLocalGateConfig, parseVerifyConfig } from "../src/config.ts";
import { LABEL_CAREFUL, LABEL_READY } from "../src/domain/gate-decision.ts";
import { fakeExec } from "./helpers.ts";

const VERIFY = parseVerifyConfig({
  install: "npm ci --ignore-scripts",
  installFallback: "npm install --ignore-scripts",
  timeoutSeconds: 60,
  overrides: { frontend: ["npm run lint", "npm run build"], application: ["npx tsc --noEmit"] },
});

/** Virtual repo: path → file content (package.json text, or "" for presence only). */
function repo(files: Record<string, string>) {
  return {
    exists: (p: string) => p in files,
    readFile: (p: string) => {
      const v = files[p];
      if (v === undefined) throw new Error(`ENOENT ${p}`);
      return v;
    },
  };
}
const pkg = (scripts: Record<string, string> = {}) => JSON.stringify({ name: "x", scripts });

function verifier(files: Record<string, string>, handler: Parameters<typeof fakeExec>[0] = () => ({})) {
  const f = fakeExec(handler);
  const v = createVerifier({ exec: f.exec, fs: repo(files), config: VERIFY, repoDir: "/ws" });
  return { ...f, v };
}
const cmds = (calls: { command: string; args: readonly string[] }[]) => calls.map((c) => [c.command, ...c.args].join(" "));

describe("verify helpers", () => {
  it("splitCommand honours quotes; isDockerFile; findPackageDir", () => {
    assert.deepEqual(splitCommand(`npm run "my script" 'a b' c`), ["npm", "run", "my script", "a b", "c"]);
    assert.ok(isDockerFile("api-server/Dockerfile"));
    assert.ok(isDockerFile("a/Dockerfile.prod"));
    assert.ok(isDockerFile("a/.dockerignore"));
    assert.ok(!isDockerFile("a/docker.js"));
    const exists = (p: string) => p === "/ws/app/package.json" || p === "/ws/package.json";
    assert.equal(findPackageDir("app/src/deep/a.js", "/ws", exists), "app");
    assert.equal(findPackageDir("tool/x.js", "/ws", exists), ".");
    assert.equal(findPackageDir("tool/x.js", "/ws", () => false), null);
  });
});

describe("verifier", () => {
  it("Dockerfile-only change: skipped, nothing runs", async () => {
    const { v, calls } = verifier({});
    const r = await v.verify(["api-server/Dockerfile", "api-server/.dockerignore"]);
    assert.equal(r.status, "skipped");
    assert.equal(calls.length, 0);
  });

  it("uses a real test script first, after installing once", async () => {
    const { v, calls } = verifier({ "/ws/pkg/package.json": pkg({ test: "jest", build: "tsc" }), "/ws/pkg/tsconfig.json": "" });
    const r = await v.verify(["pkg/src/a.ts"]);
    assert.equal(r.status, "passed");
    assert.deepEqual(cmds(calls), ["npm ci --ignore-scripts", "npm test"]);
    assert.equal(calls[0]?.options.cwd, "/ws/pkg");
  });

  it("ignores npm's placeholder test script and falls to tsc when tsconfig exists", async () => {
    const { v, calls } = verifier({
      "/ws/pkg/package.json": pkg({ test: 'echo "Error: no test specified" && exit 1', build: "x" }),
      "/ws/pkg/tsconfig.json": "",
    });
    assert.equal((await v.verify(["pkg/a.ts"])).status, "passed");
    assert.deepEqual(cmds(calls), ["npm ci --ignore-scripts", "npx tsc --noEmit"]);
  });

  it("then build, then lint", async () => {
    const b = verifier({ "/ws/p/package.json": pkg({ build: "x", lint: "y" }) });
    await b.v.verify(["p/a.js"]);
    assert.deepEqual(cmds(b.calls), ["npm ci --ignore-scripts", "npm run build"]);
    const l = verifier({ "/ws/p/package.json": pkg({ lint: "y" }) });
    await l.v.verify(["p/a.js"]);
    assert.deepEqual(cmds(l.calls), ["npm ci --ignore-scripts", "npm run lint"]);
  });

  it("overrides from config/verify.json win", async () => {
    const { v, calls } = verifier({ "/ws/frontend/package.json": pkg({ test: "vitest" }) });
    assert.equal((await v.verify(["frontend/src/Login.jsx"])).status, "passed");
    assert.deepEqual(cmds(calls), ["npm ci --ignore-scripts", "npm run lint", "npm run build"]);
  });

  it("with no scripts, node --check runs on each changed js file, with no install (api-server case)", async () => {
    const { v, calls } = verifier({ "/ws/api-server/package.json": pkg({ start: "node app.js" }) });
    const r = await v.verify(["api-server/app.js", "api-server/lib/x.mjs", "api-server/readme.md"]);
    assert.equal(r.status, "passed");
    assert.deepEqual(cmds(calls), ["node --check app.js", "node --check lib/x.mjs"]);
    assert.equal(calls[0]?.options.cwd, "/ws/api-server");
  });

  it("skipped when nothing applies (e.g. only a .md file and no package scripts)", async () => {
    const { v } = verifier({ "/ws/p/package.json": pkg() });
    assert.equal((await v.verify(["p/README.md"])).status, "skipped");
  });

  it("falls back to npm install when npm ci fails; fails when both fail", async () => {
    const files = { "/ws/p/package.json": pkg({ test: "t" }) };
    const ok = verifier(files, (c) => (c.args[0] === "ci" ? { code: 1, stderr: "lock mismatch" } : {}));
    assert.equal((await ok.v.verify(["p/a.js"])).status, "passed");
    assert.deepEqual(cmds(ok.calls), ["npm ci --ignore-scripts", "npm install --ignore-scripts", "npm test"]);

    const bad = verifier(files, (c) => (c.command === "npm" && c.args[0] !== "test" ? { code: 1, stderr: "E404" } : {}));
    const r = await bad.v.verify(["p/a.js"]);
    assert.equal(r.status, "failed");
    assert.match(r.reason, /install failed in p/);
    assert.ok(!cmds(bad.calls).includes("npm test"));
  });

  it("installs once per package across calls (cached) and reports the failing command", async () => {
    const files = { "/ws/p/package.json": pkg({ test: "t" }) };
    const { v, calls } = verifier(files, (c) => (c.args[0] === "test" ? { code: 1, stdout: "1 failing" } : {}));
    const r1 = await v.verify(["p/a.js"]);
    const r2 = await v.verify(["p/b.js"]);
    assert.equal(r1.status, "failed");
    assert.match(r1.reason, /'npm test' failed in p \(exit 1\)/);
    assert.match(r1.steps.at(-1)?.outputTail ?? "", /1 failing/);
    assert.equal(r2.status, "failed");
    assert.equal(cmds(calls).filter((c) => c.startsWith("npm ci")).length, 1);
  });

  it("stops at the first failing command of an override", async () => {
    const { v, calls } = verifier({ "/ws/frontend/package.json": pkg() }, (c) => (c.args.join(" ") === "run lint" ? { code: 1 } : {}));
    assert.equal((await v.verify(["frontend/a.jsx"])).status, "failed");
    assert.ok(!cmds(calls).includes("npm run build"));
  });

  it("verifies each affected package, in a stable order", async () => {
    const { v, calls } = verifier({ "/ws/b/package.json": pkg({ build: "x" }), "/ws/a/package.json": pkg({ build: "x" }) });
    assert.equal((await v.verify(["b/x.js", "a/y.js"])).status, "passed");
    assert.deepEqual(calls.map((c) => c.options.cwd), ["/ws/a", "/ws/a", "/ws/b", "/ws/b"]);
  });

  it("marks timeouts in the output tail; an unreadable package.json falls back to node --check", async () => {
    const t = verifier({ "/ws/p/package.json": pkg({ test: "t" }) }, (c) => (c.args[0] === "test" ? { code: 143, timedOut: true } : {}));
    assert.match((await t.v.verify(["p/a.js"])).steps.at(-1)?.outputTail ?? "", /timed out/);
    const broken = verifier({ "/ws/p/package.json": "{ nope" });
    assert.equal((await broken.v.verify(["p/a.js"])).status, "passed");
    assert.deepEqual(cmds(broken.calls), ["node --check a.js"]);
    assert.equal(broken.v.findPackageDir("p/a.js"), "p");
  });
});

// ---- local gate ------------------------------------------------------------------------------

const GATE_CFG = parseLocalGateConfig({
  ruleMap: {
    "javascript:S6853": ["jsx-a11y/label-has-associated-control"],
    "javascript:S5689": ["sonarjs/x-powered-by"],
    "javascript:S9383": [],
    "docker:S6500": [],
  },
});

const eslintJson = (messages: { ruleId: string | null; fatal?: boolean }[]) => JSON.stringify([{ filePath: "x", messages }]);

describe("local gate helpers", () => {
  it("relevantRuleIds: mapped rules, sonarjs/*, parse errors; not other plugins", () => {
    const rel = relevantRuleIds(GATE_CFG);
    assert.ok(rel("jsx-a11y/label-has-associated-control"));
    assert.ok(rel("sonarjs/anything"));
    assert.ok(rel(PARSE_ERROR_RULE));
    assert.ok(!rel("jsx-a11y/alt-text"));
    assert.ok(!rel("no-unused-vars"));
  });

  it("countRuleHits counts relevant rules and fatal parse errors, ignoring the rest", () => {
    const counts = countRuleHits(
      eslintJson([
        { ruleId: "jsx-a11y/label-has-associated-control" },
        { ruleId: "jsx-a11y/label-has-associated-control" },
        { ruleId: "no-undef" },
        { ruleId: null, fatal: true },
        { ruleId: null },
      ]),
      relevantRuleIds(GATE_CFG),
    );
    assert.deepEqual(counts, { "jsx-a11y/label-has-associated-control": 2, [PARSE_ERROR_RULE]: 1 });
  });

  it("countRuleHits rejects non-JSON and non-array output; isLintable by extension", () => {
    assert.throws(() => countRuleHits("oops", () => true), LocalGateError);
    assert.throws(() => countRuleHits("{}", () => true), LocalGateError);
    assert.deepEqual(countRuleHits("[]", () => true), {});
    for (const f of ["a.js", "a.jsx", "a.mjs", "a.ts", "a.tsx", "a.cts"]) assert.ok(isLintable(f), f);
    for (const f of ["Dockerfile", "a.json", "a.md"]) assert.ok(!isLintable(f), f);
  });
});

describe("local gate evaluate", () => {
  function gate(opts: {
    before: Record<string, string | null>;
    after: Record<string, string | null>;
    lint: (content: string, file: string) => { ruleId: string | null; fatal?: boolean }[] | { code: number; stderr: string };
  }) {
    const f = fakeExec((c) => {
      const result = opts.lint(c.options.input ?? "", c.args[c.args.indexOf("--stdin-filename") + 1] ?? "");
      if (!Array.isArray(result)) return { code: result.code, stderr: result.stderr };
      return { code: result.length > 0 ? 1 : 0, stdout: eslintJson(result) };
    });
    const g = createLocalGate({
      exec: f.exec,
      config: GATE_CFG,
      gateRoot: "/nc",
      repoDir: "/ws",
      showAtRef: async (_ref, path) => opts.before[path] ?? null,
      readWorking: async (path) => opts.after[path] ?? null,
    });
    return { ...f, g };
  }

  const S6853 = "jsx-a11y/label-has-associated-control";

  it("auto issue fixed locally → pass, labelled ready; eslint is run from the clone with our own config", async () => {
    const { g, calls } = gate({
      before: { "src/Login.jsx": "BAD" },
      after: { "src/Login.jsx": "GOOD" },
      lint: (content) => (content === "BAD" ? [{ ruleId: S6853 }, { ruleId: "no-undef" }] : []),
    });
    const ev = await g.evaluate({ baseRef: "origin/main", files: ["src/Login.jsx"], ruleKey: "javascript:S6853", tier: "auto" });
    assert.equal(ev.decision.passed, true);
    assert.deepEqual(ev.decision.labels, [LABEL_READY]);
    assert.deepEqual(ev.before, { [S6853]: 1 });
    assert.deepEqual(ev.after, {});
    assert.deepEqual(ev.filesAnalyzed, ["src/Login.jsx"]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.command, "/nc/node_modules/.bin/eslint");
    assert.equal(calls[0]?.options.cwd, "/ws");
    assert.deepEqual(calls[0]?.args.slice(0, 3), ["--no-config-lookup", "-c", "/nc/config/eslint.gate.mjs"]);
    assert.ok(calls[0]?.args.includes("--stdin"));
  });

  it("fails when the rule still fires after the fix", async () => {
    const { g } = gate({ before: { "a.jsx": "x" }, after: { "a.jsx": "x" }, lint: () => [{ ruleId: S6853 }] });
    const ev = await g.evaluate({ baseRef: "main", files: ["a.jsx"], ruleKey: "javascript:S6853", tier: "auto" });
    assert.equal(ev.decision.passed, false);
  });

  it("fails when the fix introduces a parse error", async () => {
    const { g } = gate({
      before: { "a.jsx": "BAD" },
      after: { "a.jsx": "BROKEN" },
      lint: (c) => (c === "BAD" ? [{ ruleId: S6853 }] : [{ ruleId: null, fatal: true }]),
    });
    const ev = await g.evaluate({ baseRef: "main", files: ["a.jsx"], ruleKey: "javascript:S6853", tier: "auto" });
    assert.equal(ev.decision.passed, false);
    assert.match(ev.decision.reasons.join(" "), /parse-error/);
  });

  it("careful rule with no local equivalent passes on regression-free code, labelled careful-review only", async () => {
    const { g } = gate({ before: { "a.js": "x" }, after: { "a.js": "y" }, lint: () => [] });
    const ev = await g.evaluate({ baseRef: "main", files: ["a.js"], ruleKey: "javascript:S9383", tier: "careful" });
    assert.equal(ev.decision.passed, true);
    assert.equal(ev.decision.confirmation, "on_merge");
    assert.deepEqual(ev.decision.labels, [LABEL_CAREFUL]);
  });

  it("Dockerfile changes are not linted; new files have no 'before', deleted files no 'after'", async () => {
    const d = gate({ before: {}, after: {}, lint: () => assert.fail("must not lint") });
    const ev = await d.g.evaluate({ baseRef: "main", files: ["Dockerfile"], ruleKey: "docker:S6500", tier: "auto" });
    assert.equal(ev.decision.passed, true);
    assert.deepEqual(ev.filesAnalyzed, []);

    const n = gate({ before: {}, after: { "new.js": "x" }, lint: () => [] });
    assert.equal((await n.g.evaluate({ baseRef: "m", files: ["new.js"], ruleKey: "javascript:S9383", tier: "careful" })).decision.passed, true);
    assert.equal(n.calls.length, 1);
    const del = gate({ before: { "old.js": "x" }, after: {}, lint: () => [] });
    await del.g.evaluate({ baseRef: "m", files: ["old.js"], ruleKey: "javascript:S9383", tier: "careful" });
    assert.equal(del.calls.length, 1);
  });

  it("a tooling failure (exit 2) throws instead of silently passing", async () => {
    const { g } = gate({ before: { "a.js": "x" }, after: { "a.js": "x" }, lint: () => ({ code: 2, stderr: "Cannot find module eslint-plugin-sonarjs" }) });
    await assert.rejects(
      g.evaluate({ baseRef: "m", files: ["a.js"], ruleKey: "javascript:S5689", tier: "auto" }),
      (err: unknown) => err instanceof LocalGateError && /exit 2.*sonarjs/.test(err.message),
    );
  });
});
