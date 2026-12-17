// `npm run night:run [-- --no-watch]`: one Night Crew night.
// Processes the queue (one Omega workflow), then watches until RUN_UNTIL. Fully unattended: it never prompts.
// Exit codes: 0 run complete, 1 run failed or stopped, 2 setup problem (configuration, missing tools).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createGit, cloneIfMissing } from "../adapters/git.ts";
import { createGitHub } from "../adapters/github.ts";
import { type Exec, defaultExec } from "../adapters/exec.ts";
import { createLocalGate } from "../adapters/local-gate.ts";
import { createSonarClient } from "../adapters/sonar.ts";
import { runTirion } from "../adapters/tirion.ts";
import { createVerifier } from "../adapters/verify.ts";
import { ConfigError, loadConfig, loadDotEnv } from "../config.ts";
import { createCrew } from "../crew.ts";
import { LockError, runNight } from "../orchestrator.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");

function out(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Checks the external tools before anything is changed. Returns the problems found. */
async function preflight(exec: Exec): Promise<string[]> {
  const problems: string[] = [];
  const checks: [string, string[], string][] = [
    ["git", ["--version"], "git is not installed"],
    ["gh", ["auth", "status"], "gh is not logged in (run `gh auth login`)"],
    ["tirion", ["--version"], "the tirion CLI is not on PATH"],
  ];
  for (const [command, args, problem] of checks) {
    const result = await exec(command, args, { timeoutMs: 30_000 });
    if (result.code !== 0) problems.push(problem);
  }
  for (const file of ["node_modules/.bin/eslint", "config/eslint.gate.mjs"]) {
    if (!existsSync(join(ROOT, file))) problems.push(`${file} is missing (run npm install)`);
  }
  return problems;
}

async function main(): Promise<number> {
  const noWatch = process.argv.includes("--no-watch");
  loadDotEnv(join(ROOT, ".env"));

  let config;
  try {
    config = loadConfig({ rootDir: ROOT });
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      return 2;
    }
    throw err;
  }

  const exec = defaultExec;
  const problems = await preflight(exec);
  if (problems.length > 0) {
    const lines = problems.map((p) => "  - " + p).join("\n");
    process.stderr.write(`Cannot start:\n${lines}\n`);
    return 2;
  }

  const { env } = config;
  const workspaceDir = resolve(ROOT, env.workspaceDir);
  mkdirSync(dirname(workspaceDir), { recursive: true });
  try {
    const cloned = await cloneIfMissing({ exec, url: `https://github.com/${env.targetRepo}.git`, dir: workspaceDir, exists: existsSync });
    if (cloned) out(`cloned ${env.targetRepo} into ${workspaceDir}`);
  } catch (err) {
    process.stderr.write(`Cannot clone ${env.targetRepo}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  const sonar = createSonarClient({
    host: env.sonarHostUrl,
    token: env.sonarToken,
    organization: env.sonarOrganization,
    projectKey: env.targetSonarProjectKey,
  });
  const github = createGitHub({ exec, repo: env.targetRepo, ...(env.githubToken ? { token: env.githubToken } : {}) });
  const git = createGit({ exec, cwd: workspaceDir });
  const verifier = createVerifier({
    exec,
    fs: { exists: existsSync, readFile: (p) => readFileSync(p, "utf8") },
    config: config.verify,
    repoDir: workspaceDir,
  });
  const gate = createLocalGate({
    exec,
    config: config.localGate,
    gateRoot: ROOT,
    repoDir: workspaceDir,
    showAtRef: (ref, path) => git.show(ref, path),
    readWorking: (path) => {
      const file = join(workspaceDir, path);
      return Promise.resolve(existsSync(file) ? readFileSync(file, "utf8") : null);
    },
  });
  const writeText = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };

  const summary = await runNight({
    config,
    rootDir: ROOT,
    noWatch,
    echo: out,
    writeText,
    reportTemplate: readFileSync(join(ROOT, "templates", "morning-report.md"), "utf8"),
    makeCrew: (ctx) =>
      createCrew({
        config,
        ledger: ctx.ledger,
        logger: ctx.logger,
        sonar,
        github,
        git,
        verifier,
        gate,
        runTirion: (o) =>
          runTirion({
            exec,
            ...o,
            timeoutSeconds: env.tirionTimeoutSeconds,
            maxModelRequests: env.tirionMaxModelRequests,
            ...(env.tirionProviderProfile ? { providerProfile: env.tirionProviderProfile } : {}),
          }),
        promptTemplate: readFileSync(join(ROOT, "prompts", "fixer-task.md"), "utf8"),
        writeText,
        promptDir: join(ROOT, ".omega", "runs", ctx.runId, "prompts"),
        workspaceDir,
        writeReport: ctx.writeReport,
        sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
        now: () => new Date(),
        providerCooldownMs: 10 * 60_000,
        retryDelayMs: 10_000,
      }),
  });
  out(`run ${summary.runId} ${summary.status}. Morning report: ${join(summary.logDir, "morning-report.md")}`);
  return summary.status === "complete" ? 0 : 1;
}

// A stop signal leaves the ledger as it is: the next start resumes the run.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    process.stderr.write(`\n${signal} received: stopping. Run again to resume.\n`);
    process.exit(130);
  });
}

try {
  process.exitCode = await main();
} catch (err) {
  if (err instanceof LockError) process.stderr.write(`${err.message}\n`);
  else process.stderr.write(`Night Crew crashed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exitCode = 1;
}
