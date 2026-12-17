import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CommandError, defaultExec, ensureOk } from "../src/adapters/exec.ts";
import { createGit, buildCommitMessage, cloneIfMissing, parsePorcelainZ } from "../src/adapters/git.ts";
import { createGitHub, parsePrNumber } from "../src/adapters/github.ts";
import { fakeExec } from "./helpers.ts";

const PR = (n: number, head: string, extra: object = {}) => ({
  number: n,
  url: `https://github.com/o/r/pull/${n}`,
  headRefName: head,
  isDraft: true,
  state: "OPEN",
  labels: [{ name: "night-crew:ready" }],
  ...extra,
});

describe("exec", () => {
  it("ensureOk throws CommandError with the stderr tail", () => {
    const ok = { code: 0, stdout: "", stderr: "", timedOut: false };
    assert.equal(ensureOk(ok, "x"), ok);
    assert.throws(
      () => ensureOk({ code: 3, stdout: "", stderr: "boom", timedOut: false }, "git push", "git push origin x"),
      (err: unknown) => err instanceof CommandError && /exit 3.*boom/.test(err.message) && err.command === "git push origin x",
    );
  });

  it("defaultExec runs a real program, feeds stdin, reports exit codes and spawn failures", async () => {
    const echo = await defaultExec(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { input: "hello" });
    assert.equal(echo.code, 0);
    assert.equal(echo.stdout, "hello");
    const fail = await defaultExec(process.execPath, ["-e", "console.error('bad'); process.exit(4)"]);
    assert.equal(fail.code, 4);
    assert.match(fail.stderr, /bad/);
    const missing = await defaultExec("definitely-not-a-program-xyz", []);
    assert.equal(missing.code, 127);
    const env = await defaultExec(process.execPath, ["-p", "process.env.ONLY ?? 'unset'"], { env: { ONLY: "1", PATH: process.env["PATH"] } });
    assert.equal(env.stdout.trim(), "1");
  });

  it("defaultExec kills a process that exceeds timeoutMs", async () => {
    const r = await defaultExec(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 100 });
    assert.equal(r.timedOut, true);
    assert.notEqual(r.code, 0);
  });
});

describe("github adapter", () => {
  const make = (handler: Parameters<typeof fakeExec>[0]) => {
    const f = fakeExec(handler);
    return { ...f, gh: createGitHub({ exec: f.exec, repo: "o/r", token: "TKN", env: { PATH: "/bin" } }) };
  };

  it("lists only night-crew PRs and passes the token as GH_TOKEN", async () => {
    const { gh, calls } = make(() => ({ stdout: JSON.stringify([PR(1, "night-crew/A"), PR(2, "feature/x"), PR(3, "night-crew/B")]) }));
    const prs = await gh.listNightCrewPrs();
    assert.deepEqual(prs.map((p) => p.number), [1, 3]);
    assert.deepEqual(prs[0]?.labels, ["night-crew:ready"]);
    assert.equal(calls[0]?.command, "gh");
    assert.deepEqual(calls[0]?.args.slice(0, 5), ["pr", "list", "--repo", "o/r", "--state"]);
    assert.deepEqual(calls[0]?.options.env, { PATH: "/bin", GH_TOKEN: "TKN" });
  });

  it("findOpenPrForBranch reuses an existing PR (idempotent open) and returns null otherwise", async () => {
    const hit = make(() => ({ stdout: JSON.stringify([PR(5, "night-crew/K")]) }));
    assert.equal((await hit.gh.findOpenPrForBranch("night-crew/K"))?.number, 5);
    assert.ok(hit.calls[0]?.args.includes("--head"));
    const miss = make(() => ({ stdout: "[]" }));
    assert.equal(await miss.gh.findOpenPrForBranch("night-crew/K"), null);
    const blank = make(() => ({ stdout: "" }));
    assert.equal(await blank.gh.findOpenPrForBranch("night-crew/K"), null);
  });

  it("creates a draft PR and parses the number from the URL", async () => {
    const { gh, calls } = make(() => ({ stdout: "Creating pull request...\nhttps://github.com/o/r/pull/42\n" }));
    const pr = await gh.createPr({ branch: "night-crew/K", base: "main", title: "t", body: "b", draft: true });
    assert.deepEqual(pr, { number: 42, url: "https://github.com/o/r/pull/42" });
    assert.ok(calls[0]?.args.includes("--draft"));
    const ready = make(() => ({ stdout: "https://github.com/o/r/pull/7" }));
    await ready.gh.createPr({ branch: "b", base: "main", title: "t", body: "b" });
    assert.ok(!ready.calls[0]?.args.includes("--draft"));
  });

  it("labels, comments, ready and draft use the right gh commands", async () => {
    const { gh, calls } = make(() => ({}));
    await gh.ensureLabels([{ name: "night-crew:ready", color: "0e8a16", description: "d" }]);
    await gh.addLabels(3, ["night-crew:ready", "x"]);
    await gh.addLabels(3, []);
    await gh.comment(3, "hello");
    await gh.markReady(3);
    await gh.markDraft(3);
    assert.equal(calls.length, 5);
    assert.ok(calls[0]?.args.includes("--force"));
    assert.deepEqual(calls[1]?.args, ["pr", "edit", "3", "--repo", "o/r", "--add-label", "night-crew:ready,x"]);
    assert.equal(calls[2]?.options.input, "hello");
    assert.deepEqual(calls[3]?.args, ["pr", "ready", "3", "--repo", "o/r"]);
    assert.deepEqual(calls[4]?.args, ["pr", "ready", "3", "--repo", "o/r", "--undo"]);
  });

  it("reads the default branch", async () => {
    const { gh } = make(() => ({ stdout: JSON.stringify({ defaultBranchRef: { name: "main" } }) }));
    assert.equal(await gh.getDefaultBranch(), "main");
    const bad = make(() => ({ stdout: "{}" }));
    await assert.rejects(bad.gh.getDefaultBranch(), /default branch/);
  });

  it("surfaces gh failures and malformed output", async () => {
    await assert.rejects(make(() => ({ code: 1, stderr: "HTTP 401" })).gh.listNightCrewPrs(), /HTTP 401/);
    await assert.rejects(make(() => ({ stdout: "{}" })).gh.listNightCrewPrs(), /JSON array/);
    await assert.rejects(make(() => ({ stdout: JSON.stringify([{ number: 1 }]) })).gh.listNightCrewPrs(), /without number/);
    assert.throws(() => parsePrNumber("no url"), /pull request number/);
  });
});

describe("git adapter", () => {
  const make = (handler: Parameters<typeof fakeExec>[0]) => {
    const f = fakeExec(handler);
    return { ...f, git: createGit({ exec: f.exec, cwd: "/ws/repo", identity: { name: "Night Crew", email: "nc@example.com" } }) };
  };

  it("builds a commit message whose subject carries the idempotency marker", () => {
    const msg = buildCommitMessage({ issueKey: "K1", ruleKey: "javascript:S6853", summary: "added htmlFor" });
    assert.equal(msg.split("\n")[0], "night-crew(K1): fix javascript:S6853");
    assert.match(msg, /Night-Crew-Issue: K1/);
    assert.match(msg, /added htmlFor/);
    assert.ok(!buildCommitMessage({ issueKey: "K", ruleKey: "r" }).includes("undefined"));
  });

  it("parses porcelain -z output, including renames and spaces", () => {
    const files = parsePorcelainZ(" M a/b.js\0?? new file.ts\0R  new.js\0old.js\0");
    assert.deepEqual(files, [
      { path: "a/b.js", status: " M" },
      { path: "new file.ts", status: "??" },
      { path: "new.js", status: "R " },
    ]);
    assert.deepEqual(parsePorcelainZ(""), []);
  });

  it("findIssueCommit probes the branch; null when the branch or commit is absent", async () => {
    const hit = make((c) => (c.args.includes("show-ref") ? {} : { stdout: "abc123\n" }));
    assert.equal(await hit.git.findIssueCommit({ branch: "night-crew/K", baseRef: "origin/main", issueKey: "K" }), "abc123");
    const log = hit.calls.find((c) => c.args.includes("log"));
    assert.ok(log?.args.includes("origin/main..night-crew/K"));
    assert.ok(log?.args.includes("--grep=night-crew(K):"));
    assert.deepEqual(log?.args.slice(0, 4), ["-c", "user.name=Night Crew", "-c", "user.email=nc@example.com"]);

    const noBranch = make((c) => (c.args.includes("show-ref") ? { code: 1 } : {}));
    assert.equal(await noBranch.git.findIssueCommit({ branch: "b", baseRef: "main", issueKey: "K" }), null);
    const noCommit = make(() => ({ stdout: "\n" }));
    assert.equal(await noCommit.git.findIssueCommit({ branch: "b", baseRef: "main", issueKey: "K" }), null);
  });

  it("checkoutBranch reuses an existing branch and creates a missing one from the start point", async () => {
    const line = (c: { args: readonly string[] }) => c.args.slice(4).join(" "); // drop the 4 identity args
    const exists = make(() => ({}));
    await exists.git.checkoutBranch("b", "origin/main");
    assert.ok(exists.calls.some((c) => line(c) === "checkout b"));
    const missing = make((c) => (c.args.includes("show-ref") ? { code: 1 } : {}));
    await missing.git.checkoutBranch("b", "origin/main");
    assert.ok(missing.calls.some((c) => line(c) === "checkout -b b origin/main"));
  });

  it("commitAll stages everything, commits and returns the sha", async () => {
    const { git, calls } = make((c) => (c.args.includes("rev-parse") ? { stdout: "deadbeef\n" } : {}));
    assert.equal(await git.commitAll("msg"), "deadbeef");
    const verbs = calls.map((c) => c.args.filter((a) => !a.startsWith("user.") && a !== "-c")[0]);
    assert.deepEqual(verbs, ["add", "commit", "rev-parse"]);
  });

  it("remoteBranchSha, push, discardChanges, show, fetchOrigin, filesChangedSince, changedFiles, current branch", async () => {
    const sha = make(() => ({ stdout: "cafe0001\trefs/heads/night-crew/K\n" }));
    assert.equal(await sha.git.remoteBranchSha("night-crew/K"), "cafe0001");
    const none = make(() => ({ stdout: "" }));
    assert.equal(await none.git.remoteBranchSha("x"), null);

    const f = make((c) => {
      if (c.args.includes("--name-only")) return { stdout: "a.js\0b.js\0" };
      if (c.args.includes("--porcelain=v1")) return { stdout: " M a.js\0" };
      if (c.args.includes("--abbrev-ref")) return { stdout: "main\n" };
      if (c.args[c.args.length - 1] === "main:gone.js") return { code: 128 };
      return { stdout: "content" };
    });
    await f.git.push("night-crew/K");
    await f.git.discardChanges();
    await f.git.fetchOrigin();
    assert.equal(await f.git.show("main", "a.js"), "content");
    assert.equal(await f.git.show("main", "gone.js"), null);
    assert.deepEqual(await f.git.filesChangedSince("origin/main"), ["a.js", "b.js"]);
    assert.deepEqual(await f.git.changedFiles(), [{ path: "a.js", status: " M" }]);
    assert.equal(await f.git.currentBranch(), "main");
    const text = f.calls.map((c) => c.args.join(" ")).join("\n");
    assert.match(text, /push --set-upstream origin night-crew\/K/);
    assert.match(text, /reset --hard/);
    assert.match(text, /clean -fd/);
    assert.match(text, /fetch origin --prune/);
  });

  it("throws CommandError when a git command fails", async () => {
    const { git } = make(() => ({ code: 128, stderr: "fatal: not a repo" }));
    await assert.rejects(git.headSha(), /fatal: not a repo/);
  });

  it("cloneIfMissing clones once", async () => {
    const f = fakeExec(() => ({}));
    assert.equal(await cloneIfMissing({ exec: f.exec, url: "u", dir: "/ws/r", exists: () => false }), true);
    assert.deepEqual(f.calls[0]?.args, ["clone", "u", "/ws/r"]);
    assert.equal(await cloneIfMissing({ exec: f.exec, url: "u", dir: "/ws/r", exists: (p) => p === "/ws/r/.git" }), false);
    assert.equal(f.calls.length, 1);
  });
});
