import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Exec, type ExecOptions, type ExecResult } from "../src/adapters/exec.ts";
import { normalizeIssue } from "../src/adapters/sonar.ts";
import { parseRuleTiers } from "../src/config.ts";
import type { RuleTiers, SonarIssue } from "../src/domain/types.ts";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, "test", "fixtures", "sonar", name), "utf8"));
}

export function fixtureIssues(): SonarIssue[] {
  const body = fixture("issues-search.json") as { issues: unknown[] };
  return body.issues.map(normalizeIssue);
}

export function realRuleTiers(): RuleTiers {
  return parseRuleTiers(JSON.parse(readFileSync(join(ROOT, "config", "rule-tiers.json"), "utf8")));
}

export function makeIssue(overrides: Partial<SonarIssue> & { key: string }): SonarIssue {
  return {
    rule: "javascript:S6853",
    severity: "MAJOR",
    type: "CODE_SMELL",
    status: "OPEN",
    component: `proj:${overrides.filePath ?? "app/src/a.jsx"}`,
    filePath: "app/src/a.jsx",
    line: 1,
    message: "msg",
    effort: "5min",
    effortMinutes: 5,
    ...overrides,
  };
}

export interface Call {
  command: string;
  args: readonly string[];
  options: ExecOptions;
}

export type Reply = Partial<ExecResult> | undefined;

/** A scripted exec: `handler` returns the reply for each call; unspecified fields default to a clean exit 0. */
export function fakeExec(handler: (call: Call, index: number) => Reply | Promise<Reply>): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (command, args, options = {}) => {
    const call = { command, args, options };
    calls.push(call);
    const reply = (await handler(call, calls.length - 1)) ?? {};
    return { code: 0, stdout: "", stderr: "", timedOut: false, ...reply };
  };
  return { exec, calls };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
