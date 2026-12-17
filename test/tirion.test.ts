import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTirionArgs,
  isProviderDrop,
  parseFinalMessage,
  runTirion,
  tirionEnv,
  type TirionRunOptions,
} from "../src/adapters/tirion.ts";
import { fakeExec, type Reply } from "./helpers.ts";

const BASE = {
  promptFile: "/runs/r1/tirion/K1.prompt.md",
  cwd: "/ws/repo",
  resultFile: "/runs/r1/tirion/K1.result.json",
  timeoutSeconds: 900,
  maxModelRequests: 25,
};

function memFs(results: (string | undefined)[]) {
  let i = -1;
  const removed: string[] = [];
  return {
    removed,
    fs: {
      rm: async (p: string) => {
        removed.push(p);
        i++;
      },
      readFile: async () => {
        const r = results[Math.min(i, results.length - 1)];
        if (r === undefined) throw new Error("ENOENT");
        return r;
      },
    },
  };
}

function setup(replies: Reply[], results: (string | undefined)[] = [undefined], extra: Partial<TirionRunOptions> = {}) {
  const { exec, calls } = fakeExec((_c, n) => replies[Math.min(n, replies.length - 1)]);
  const mem = memFs(results);
  const sleeps: number[] = [];
  const retries: { attempt: number; reason: string; delayMs: number }[] = [];
  const run = () =>
    runTirion({
      ...BASE,
      exec,
      fs: mem.fs,
      backoffMs: 10,
      sleep: async (ms) => void sleeps.push(ms),
      onRetry: (info) => void retries.push(info),
      parentEnv: { PATH: "/bin", HOME: "/home/u", SONAR_TOKEN: "s", GITHUB_TOKEN: "g", TIRION_X: "1", GH_TOKEN: "g" },
      ...extra,
    });
  return { run, calls, sleeps, retries, mem };
}

describe("buildTirionArgs", () => {
  it("matches the documented headless command", () => {
    const args = buildTirionArgs(BASE);
    assert.deepEqual(args.slice(0, 2), ["--prompt", `@${BASE.promptFile}`]);
    const flag = (name: string) => args[args.indexOf(name) + 1];
    assert.equal(flag("--cd"), "/ws/repo");
    assert.equal(flag("--mode"), "build");
    assert.equal(flag("--access"), "workspace");
    assert.equal(flag("--prompt-permission-mode"), "fail-on-ask");
    assert.equal(flag("--format"), "result-json");
    assert.equal(flag("--result-file"), BASE.resultFile);
    assert.equal(flag("--timeout"), "900");
    assert.equal(flag("--max-model-requests"), "25");
    assert.ok(args.includes("--quiet"));
    assert.ok(!args.includes("--build-provider-profile"));
  });

  it("pins the provider profile when configured", () => {
    const args = buildTirionArgs({ ...BASE, providerProfile: "claude_code" });
    assert.equal(args[args.indexOf("--build-provider-profile") + 1], "claude_code");
  });
});

describe("tirionEnv", () => {
  it("keeps PATH, the real HOME and TIRION_*, and withholds tokens", () => {
    const env = tirionEnv({ PATH: "/bin", HOME: "/home/u", TIRION_Y: "1", SONAR_TOKEN: "s", GITHUB_TOKEN: "g", GH_TOKEN: "g", ANTHROPIC_API_KEY: "k" });
    assert.deepEqual(env, { PATH: "/bin", HOME: "/home/u", TIRION_Y: "1" });
  });
});

describe("isProviderDrop / parseFinalMessage", () => {
  it("recognises exit 75 and the provider-drop message, but not a clean exit or a plain failure", () => {
    assert.equal(isProviderDrop(75, ""), true);
    assert.equal(isProviderDrop(1, "Error: Claude Code stopped before it answered"), true);
    assert.equal(isProviderDrop(1, "claude code STOPPED BEFORE IT ANSWERED"), true);
    assert.equal(isProviderDrop(0, "Claude Code stopped before it answered"), false);
    assert.equal(isProviderDrop(1, "some other error"), false);
  });

  it("parses FIXED / SKIPPED lines", () => {
    assert.deepEqual(parseFinalMessage("FIXED: added htmlFor\nNote: none"), { kind: "fixed", summary: "added htmlFor" });
    assert.deepEqual(parseFinalMessage("blah\nSKIPPED: unsafe"), { kind: "skipped", summary: "unsafe" });
    assert.equal(parseFinalMessage("I did stuff").kind, "unknown");
    assert.equal(parseFinalMessage(undefined).kind, "unknown");
  });
});

describe("runTirion", () => {
  it("done on exit 0, reads the result file, runs once with minimal env and empty stdin", async () => {
    const t = setup([{ code: 0 }], [JSON.stringify({ outcome: { status: "completed" }, final_text: "FIXED: x" })]);
    const r = await t.run();
    assert.equal(r.status, "done");
    assert.equal(r.attempts, 1);
    assert.equal(r.outcomeStatus, "completed");
    assert.equal(r.finalText, "FIXED: x");
    assert.equal(t.calls.length, 1);
    const call = t.calls[0]!;
    assert.equal(call.command, "tirion");
    assert.equal(call.options.input, "");
    assert.equal(call.options.cwd, "/ws/repo");
    assert.deepEqual(call.options.env, { PATH: "/bin", HOME: "/home/u", TIRION_X: "1" });
    assert.equal(call.options.timeoutMs, (900 + 120) * 1000);
    assert.deepEqual(t.mem.removed, [BASE.resultFile]);
  });

  it("tolerates a missing or garbled result file", async () => {
    assert.equal((await setup([{ code: 0 }], [undefined]).run()).finalText, undefined);
    assert.equal((await setup([{ code: 0 }], ["not json"]).run()).status, "done");
  });

  it("retries exit 75 with exponential backoff, then succeeds; a drop is never a failed fix", async () => {
    const t = setup([{ code: 75 }, { code: 75 }, { code: 0 }]);
    const r = await t.run();
    assert.equal(r.status, "done");
    assert.equal(r.attempts, 3);
    assert.deepEqual(t.sleeps, [10, 20]);
    assert.deepEqual(t.retries.map((x) => x.attempt), [1, 2]);
    assert.match(t.retries[0]!.reason, /75/);
    assert.equal(t.mem.removed.length, 3); // result file cleared before every attempt
  });

  it("retries 'Claude Code stopped before it answered' (exit 1)", async () => {
    const t = setup([{ code: 1, stderr: "Claude Code stopped before it answered" }, { code: 0 }]);
    const r = await t.run();
    assert.equal(r.status, "done");
    assert.equal(r.attempts, 2);
    assert.match(t.retries[0]!.reason, /stopped before it answered/);
  });

  it("finds the drop message in the result file too", async () => {
    const t = setup([{ code: 1 }, { code: 0 }], [JSON.stringify({ outcome: { status: "failed" }, error: "Claude Code stopped before it answered" }), undefined]);
    assert.equal((await t.run()).attempts, 2);
  });

  it("gives up after 2 retries (3 attempts) as provider_unavailable, not failed", async () => {
    const t = setup([{ code: 75 }]);
    const r = await t.run();
    assert.equal(r.status, "provider_unavailable");
    assert.equal(r.attempts, 3);
    assert.equal(t.calls.length, 3);
    assert.match(r.detail, /gave up after 3 attempts/);
  });

  it("maxRetries 0 means a single attempt", async () => {
    const t = setup([{ code: 75 }], [undefined], { maxRetries: 0 });
    const r = await t.run();
    assert.equal(r.status, "provider_unavailable");
    assert.equal(r.attempts, 1);
  });

  it("does not retry an ordinary failure (exit 1) or a bad command (exit 2)", async () => {
    const t = setup([{ code: 1, stderr: "model refused" }]);
    const r = await t.run();
    assert.equal(r.status, "failed");
    assert.equal(r.attempts, 1);
    assert.match(r.detail, /model refused/);
    const bad = await setup([{ code: 2 }]).run();
    assert.equal(bad.status, "failed");
    assert.match(bad.detail, /bad command/);
  });

  it("maps 130, 143 and an exec timeout to timeout, without retrying", async () => {
    for (const reply of [{ code: 130 }, { code: 143 }, { code: 143, timedOut: true }]) {
      const t = setup([reply]);
      const r = await t.run();
      assert.equal(r.status, "timeout");
      assert.equal(t.calls.length, 1);
    }
  });
});
