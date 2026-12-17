// Loads and validates the environment (.env, via process.loadEnvFile) and config/*.json.
// Agents never read .env themselves: only this module does, at runtime.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RuleTiers } from "./domain/types.ts";

export class ConfigError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    const lines = issues.map((i) => `  - ${i}`).join("\n");
    super(`Invalid configuration:\n${lines}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

export interface EnvConfig {
  /** Optional: gh can also be logged in on its own. */
  githubToken?: string;
  targetRepo: string;
  sonarToken: string;
  sonarOrganization: string;
  sonarHostUrl: string;
  targetSonarProjectKey: string;
  workspaceDir: string;
  runLogDir: string;
  morningReportWebhookUrl?: string;
  maxFixesPerNight: number;
  runUntil: { hour: number; minute: number; raw: string };
  tirionMaxModelRequests: number;
  tirionTimeoutSeconds: number;
  tirionProviderProfile?: string;
  maxFilesPerFix: number;
}

export interface VerifyConfig {
  install: string;
  installFallback: string;
  timeoutSeconds: number;
  /** Package directory (relative to the repo root, POSIX) → commands to run in order. */
  overrides: Record<string, string[]>;
}

export interface LocalGateConfig {
  /** SonarQube rule key → ESLint rule ids. An empty list means "no local equivalent". */
  ruleMap: Record<string, string[]>;
}

export interface AppConfig {
  env: EnvConfig;
  ruleTiers: RuleTiers;
  verify: VerifyConfig;
  localGate: LocalGateConfig;
}

type EnvSource = Readonly<Record<string, string | undefined>>;

/** Loads `.env` into process.env if the file exists. Existing variables are not overridden. */
export function loadDotEnv(
  path = ".env",
  deps: { exists?: (p: string) => boolean; load?: (p: string) => void } = {},
): boolean {
  const exists = deps.exists ?? existsSync;
  const load = deps.load ?? ((p: string) => process.loadEnvFile(p));
  if (!exists(path)) return false;
  load(path);
  return true;
}

function present(env: EnvSource, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

function intVar(env: EnvSource, name: string, fallback: number, min: number, errors: string[]): number {
  const raw = present(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min) {
    errors.push(`${name} must be an integer >= ${min}, got '${raw}'`);
    return fallback;
  }
  return Number(raw);
}

export function parseRunUntil(raw: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

export function parseEnv(env: EnvSource): EnvConfig {
  const errors: string[] = [];
  const required = (name: string): string => {
    const v = present(env, name);
    if (v === undefined) errors.push(`${name} is required`);
    return v ?? "";
  };

  const targetRepo = required("TARGET_REPO");
  if (targetRepo && !/^[\w.-]+\/[\w.-]+$/.test(targetRepo)) {
    errors.push(`TARGET_REPO must look like owner/repo, got '${targetRepo}'`);
  }
  const sonarToken = required("SONAR_TOKEN");
  const sonarOrganization = required("SONAR_ORGANIZATION");
  const targetSonarProjectKey = required("TARGET_SONAR_PROJECT_KEY");

  const sonarHostUrl = trimTrailingSlashes(present(env, "SONAR_HOST_URL") ?? "https://sonarcloud.io");
  if (!/^https?:\/\//.test(sonarHostUrl)) errors.push(`SONAR_HOST_URL must start with http:// or https://`);

  const runUntilRaw = present(env, "RUN_UNTIL") ?? "07:00";
  const runUntil = parseRunUntil(runUntilRaw);
  if (!runUntil) errors.push(`RUN_UNTIL must be HH:MM (24h), got '${runUntilRaw}'`);

  const maxFixesPerNight = intVar(env, "MAX_FIXES_PER_NIGHT", 12, 1, errors);
  const tirionMaxModelRequests = intVar(env, "TIRION_MAX_MODEL_REQUESTS", 25, 1, errors);
  const tirionTimeoutSeconds = intVar(env, "TIRION_TIMEOUT_SECONDS", 900, 1, errors);
  const maxFilesPerFix = intVar(env, "MAX_FILES_PER_FIX", 3, 1, errors);

  const webhook = present(env, "MORNING_REPORT_WEBHOOK_URL");
  if (webhook && !/^https:\/\//.test(webhook)) errors.push("MORNING_REPORT_WEBHOOK_URL must be an https:// URL");

  if (errors.length > 0) throw new ConfigError(errors);

  const config: EnvConfig = {
    targetRepo,
    sonarToken,
    sonarOrganization,
    sonarHostUrl,
    targetSonarProjectKey,
    workspaceDir: present(env, "WORKSPACE_DIR") ?? "workspace",
    runLogDir: present(env, "RUN_LOG_DIR") ?? "runs",
    maxFixesPerNight,
    runUntil: { hour: runUntil?.hour ?? 7, minute: runUntil?.minute ?? 0, raw: runUntilRaw },
    tirionMaxModelRequests,
    tirionTimeoutSeconds,
    maxFilesPerFix,
  };
  const githubToken = present(env, "GITHUB_TOKEN");
  if (githubToken) config.githubToken = githubToken;
  if (webhook) config.morningReportWebhookUrl = webhook;
  const profile = present(env, "TIRION_PROVIDER_PROFILE");
  if (profile) config.tirionProviderProfile = profile;
  return config;
}

// ---- config/*.json validators -------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function stringArray(v: unknown, where: string, errors: string[]): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    errors.push(`${where} must be an array of strings`);
    return [];
  }
  return v as string[];
}

function stringMap(v: unknown, where: string, errors: string[]): Record<string, string> {
  if (!isRecord(v)) {
    errors.push(`${where} must be an object`);
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (k.startsWith("$")) continue; // $comment
    if (typeof val === "string") out[k] = val;
    else errors.push(`${where}.${k} must be a string`);
  }
  return out;
}

export function parseRuleTiers(raw: unknown, source = "config/rule-tiers.json"): RuleTiers {
  const errors: string[] = [];
  if (!isRecord(raw)) throw new ConfigError([`${source}: must be a JSON object`]);
  const reportOnly = raw["reportOnly"];
  const ro = isRecord(reportOnly) ? reportOnly : (errors.push(`${source}: reportOnly must be an object`), {});
  const tiers: RuleTiers = {
    auto: stringMap(raw["auto"], `${source}: auto`, errors),
    careful: stringMap(raw["careful"], `${source}: careful`, errors),
    reportOnly: {
      patterns: stringArray(ro["patterns"] ?? [], `${source}: reportOnly.patterns`, errors),
      rules: stringMap(ro["rules"] ?? {}, `${source}: reportOnly.rules`, errors),
    },
    skipPathPatterns: stringArray(raw["skipPathPatterns"] ?? [], `${source}: skipPathPatterns`, errors),
  };
  for (const rule of Object.keys(tiers.auto)) {
    if (Object.hasOwn(tiers.careful, rule)) errors.push(`${source}: rule ${rule} is in both auto and careful`);
  }
  if (errors.length > 0) throw new ConfigError(errors);
  return tiers;
}

export function parseVerifyConfig(raw: unknown, source = "config/verify.json"): VerifyConfig {
  const errors: string[] = [];
  if (!isRecord(raw)) throw new ConfigError([`${source}: must be a JSON object`]);
  const install = raw["install"];
  const installFallback = raw["installFallback"];
  const timeout = raw["timeoutSeconds"];
  if (typeof install !== "string" || !install.trim()) errors.push(`${source}: install must be a non-empty string`);
  if (typeof installFallback !== "string" || !installFallback.trim()) {
    errors.push(`${source}: installFallback must be a non-empty string`);
  }
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1) {
    errors.push(`${source}: timeoutSeconds must be a positive integer`);
  }
  const overrides: Record<string, string[]> = {};
  const rawOverrides = raw["overrides"] ?? {};
  if (!isRecord(rawOverrides)) errors.push(`${source}: overrides must be an object`);
  else {
    for (const [pkg, cmds] of Object.entries(rawOverrides)) {
      const list = stringArray(cmds, `${source}: overrides.${pkg}`, errors);
      if (list.length === 0) errors.push(`${source}: overrides.${pkg} must list at least one command`);
      overrides[pkg] = list;
    }
  }
  if (errors.length > 0) throw new ConfigError(errors);
  return {
    install: install as string,
    installFallback: installFallback as string,
    timeoutSeconds: timeout as number,
    overrides,
  };
}

export function parseLocalGateConfig(raw: unknown, source = "config/local-gate.json"): LocalGateConfig {
  const errors: string[] = [];
  if (!isRecord(raw)) throw new ConfigError([`${source}: must be a JSON object`]);
  const ruleMapRaw = raw["ruleMap"];
  const ruleMap: Record<string, string[]> = {};
  if (!isRecord(ruleMapRaw)) errors.push(`${source}: ruleMap must be an object`);
  else {
    for (const [rule, eslintRules] of Object.entries(ruleMapRaw)) {
      ruleMap[rule] = stringArray(eslintRules, `${source}: ruleMap.${rule}`, errors);
    }
  }
  if (errors.length > 0) throw new ConfigError(errors);
  return { ruleMap };
}

function readJson(path: string, readFile: (p: string) => string): unknown {
  try {
    return JSON.parse(readFile(path));
  } catch (err) {
    throw new ConfigError([`${path}: cannot read or parse JSON (${err instanceof Error ? err.message : String(err)})`]);
  }
}

/** Reads and validates everything. `rootDir` is the night-crew repo root. */
export function loadConfig(options: {
  rootDir: string;
  env?: EnvSource;
  readFile?: (path: string) => string;
}): AppConfig {
  const readFile = options.readFile ?? ((p: string) => readFileSync(p, "utf8"));
  const dir = (name: string) => join(options.rootDir, "config", name);
  return {
    env: parseEnv(options.env ?? process.env),
    ruleTiers: parseRuleTiers(readJson(dir("rule-tiers.json"), readFile)),
    verify: parseVerifyConfig(readJson(dir("verify.json"), readFile)),
    localGate: parseLocalGateConfig(readJson(dir("local-gate.json"), readFile)),
  };
}
