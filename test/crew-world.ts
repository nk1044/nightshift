// An in-memory stand-in for git, GitHub, SonarQube, the verifier, the gate and Tirion.
// It counts every side effect so tests can prove nothing runs twice, even across a simulated crash.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TirionResult } from "../src/adapters/tirion.ts";
import type { VerifyResult } from "../src/adapters/verify.ts";
import { type AppConfig, parseEnv } from "../src/config.ts";
import { type CrewDeps, createCrew } from "../src/crew.ts";
import { decideGate } from "../src/domain/gate-decision.ts";
import type { SonarIssue } from "../src/domain/types.ts";
import type { LedgerStore } from "../src/ledger.ts";
import type { RunLogger } from "../src/run-log.ts";
import { makeIssue, realRuleTiers } from "./helpers.ts";

export interface PullRequestFake {
  number: number;
  url: string;
  headRefName: string;
  isDraft: boolean;
  state: string;
  labels: string[];
}

export type TirionBehavior = "fix" | "decline" | "provider_down" | "fail";

export class World {
  issues: SonarIssue[];
  tirionBehavior: (issueKey: string) => TirionBehavior = () => "fix";
  verifyStatus: VerifyResult["status"] = "passed";
  tirionCalls = 0;
  commits = new Map<string, string>();
  remote = new Map<string, string>();
  pushes = 0;
  prs: PullRequestFake[] = [];
  prLabels = new Map<number, string[]>();
  comments: string[] = [];
  dirty = false;
  current = "main";
  commitCount = 0;

  constructor(issues: SonarIssue[]) {
    this.issues = issues;
  }

  deps(base: { ledger: LedgerStore; logger: RunLogger; writeReport?: () => void; dir?: string }): CrewDeps {
    const world: World = this; // eslint-disable-line @typescript-eslint/no-this-alias -- the fakes below are arrow-function properties of a plain object
    const dir = base.dir ?? mkdtempSync(join(tmpdir(), "crew-"));
    const config = {
      env: parseEnv({ TARGET_REPO: "o/r", SONAR_TOKEN: "t", SONAR_ORGANIZATION: "o", TARGET_SONAR_PROJECT_KEY: "o_r" }),
      ruleTiers: realRuleTiers(),
    } as unknown as AppConfig;
    return {
      config,
      ledger: base.ledger,
      logger: base.logger,
      sonar: {
        searchIssues: () => Promise.resolve(world.issues),
        getRule: (key) => Promise.resolve({ key, name: `Rule ${key}`, description: "Do the right thing." }),
        getQualityGate: () => Promise.resolve({ status: "OK", conditions: [] }),
      },
      github: {
        getDefaultBranch: () => Promise.resolve("main"),
        listNightCrewPrs: (state) => Promise.resolve(world.prs.filter((p) => state === "all" || p.state === "OPEN")),
        findOpenPrForBranch: (branch) => Promise.resolve(world.prs.find((p) => p.headRefName === branch && p.state === "OPEN") ?? null),
        createPr: (a) => {
          const number = world.prs.length + 1;
          const pr = { number, url: `https://github.com/o/r/pull/${number}`, headRefName: a.branch, isDraft: false, state: "OPEN", labels: [] };
          world.prs.push(pr);
          return Promise.resolve({ number, url: pr.url });
        },
        ensureLabels: () => Promise.resolve(),
        addLabels: (n, labels) => {
          world.prLabels.set(n, [...(world.prLabels.get(n) ?? []), ...labels]);
          return Promise.resolve();
        },
        comment: (_n, body) => {
          world.comments.push(body);
          return Promise.resolve();
        },
        markDraft: (n) => {
          const pr = world.prs.find((p) => p.number === n);
          if (pr) pr.isDraft = true;
          return Promise.resolve();
        },
      },
      git: {
        fetchOrigin: () => Promise.resolve(),
        checkoutBranch: (branch) => {
          world.current = branch;
          return Promise.resolve();
        },
        findIssueCommit: (a) => Promise.resolve(world.commits.get(a.branch) ?? null),
        changedFiles: () => Promise.resolve(world.dirty ? [{ path: "app/src/a.jsx", status: " M" }] : []),
        filesChangedSince: () => Promise.resolve(["app/src/a.jsx"]),
        commitPaths: () => {
          world.commitCount++;
          const sha = `sha${world.commitCount}00000000`;
          world.commits.set(world.current, sha);
          world.dirty = false;
          return Promise.resolve(sha);
        },
        push: (branch) => {
          world.pushes++;
          world.remote.set(branch, world.commits.get(branch) ?? "?");
          return Promise.resolve();
        },
        remoteBranchSha: (branch) => Promise.resolve(world.remote.get(branch) ?? null),
        discardChanges: () => {
          world.dirty = false;
          return Promise.resolve();
        },
      },
      verifier: {
        verify: () =>
          Promise.resolve({
            status: world.verifyStatus,
            reason: world.verifyStatus === "failed" ? "'npm test' failed in app (exit 1)" : "1 verification command(s) passed",
            steps: world.verifyStatus === "failed" ? [{ command: "npm test", code: 1, outputTail: "1 failing" }] : [],
          }),
      },
      gate: {
        evaluate: (a) =>
          Promise.resolve({
            decision: decideGate({
              tier: a.tier,
              ruleKey: a.ruleKey,
              mappedRules: ["jsx-a11y/label-has-associated-control"],
              before: { "jsx-a11y/label-has-associated-control": 1 },
              after: {},
            }),
            before: {},
            after: {},
            filesAnalyzed: [...a.files],
          }),
      },
      runTirion: (o) => {
        world.tirionCalls++;
        const key = o.promptFile.split("/").pop()?.replace(/\.md$/, "") ?? "";
        const behavior = world.tirionBehavior(key);
        const base = { exitCode: 0, attempts: 1, detail: "" };
        let result: TirionResult;
        if (behavior === "provider_down") result = { ...base, status: "provider_unavailable", exitCode: 75, attempts: 3, detail: "provider lost" };
        else if (behavior === "fail") result = { ...base, status: "failed", exitCode: 1, detail: "tirion exited 1" };
        else if (behavior === "decline") result = { ...base, status: "done", finalText: "SKIPPED: needs a design decision" };
        else {
          world.dirty = true;
          result = { ...base, status: "done", finalText: "FIXED: added htmlFor" };
        }
        return Promise.resolve(result);
      },
      promptTemplate: "Fix {{ruleKey}} ({{ruleName}}) in {{filePath}}:{{line}} [{{tier}}] max {{maxFiles}}\n{{message}}\n{{ruleDescription}}",
      writeText: () => undefined,
      promptDir: join(dir, "prompts"),
      workspaceDir: join(dir, "workspace"),
      writeReport: base.writeReport ?? (() => undefined),
      sleep: () => Promise.resolve(),
      now: () => new Date("2026-12-21T22:00:00Z"),
      providerCooldownMs: 0,
      retryDelayMs: 0,
    };
  }
}

export const AUTO_ISSUE = makeIssue({ key: "A1", rule: "javascript:S6853", filePath: "app/src/a.jsx", line: 5 });
export const CAREFUL_ISSUE = makeIssue({ key: "C1", rule: "javascript:S9383", filePath: "app/src/b.js", line: 9, effortMinutes: 10, effort: "10min" });

export { createCrew };
