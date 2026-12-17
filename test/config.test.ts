import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  ConfigError,
  loadConfig,
  loadDotEnv,
  parseEnv,
  parseLocalGateConfig,
  parseRuleTiers,
  parseRunUntil,
  parseVerifyConfig,
} from "../src/config.ts";
import { ROOT } from "./helpers.ts";

const GOOD_ENV = {
  TARGET_REPO: "nk1044/Vercel_Clone",
  SONAR_TOKEN: "tok",
  SONAR_ORGANIZATION: "nk1044",
  TARGET_SONAR_PROJECT_KEY: "nk1044_Vercel_Clone",
};

function configError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ConfigError, String(err));
    return err;
  }
  assert.fail("expected ConfigError");
}

const readJson = (name: string): unknown => JSON.parse(readFileSync(join(ROOT, "config", name), "utf8"));

describe("parseEnv", () => {
  it("applies defaults", () => {
    const env = parseEnv(GOOD_ENV);
    assert.equal(env.sonarHostUrl, "https://sonarcloud.io");
    assert.equal(env.maxFixesPerNight, 12);
    assert.deepEqual(env.runUntil, { hour: 7, minute: 0, raw: "07:00" });
    assert.equal(env.tirionMaxModelRequests, 25);
    assert.equal(env.tirionTimeoutSeconds, 900);
    assert.equal(env.maxFilesPerFix, 3);
    assert.equal(env.workspaceDir, "workspace");
    assert.equal(env.runLogDir, "runs");
    assert.equal(env.githubToken, undefined);
  });

  it("reads overrides and trims values", () => {
    const env = parseEnv({
      ...GOOD_ENV,
      SONAR_HOST_URL: " https://sonar.example.com/// ",
      MAX_FIXES_PER_NIGHT: "15",
      RUN_UNTIL: "6:30",
      GITHUB_TOKEN: "ghp",
      TIRION_PROVIDER_PROFILE: "claude_code",
      MORNING_REPORT_WEBHOOK_URL: "https://discord.example/hook",
    });
    assert.equal(env.sonarHostUrl, "https://sonar.example.com");
    assert.equal(env.maxFixesPerNight, 15);
    assert.equal(env.runUntil.hour, 6);
    assert.equal(env.runUntil.minute, 30);
    assert.equal(env.githubToken, "ghp");
    assert.equal(env.tirionProviderProfile, "claude_code");
    assert.equal(env.morningReportWebhookUrl, "https://discord.example/hook");
  });

  it("reports every problem at once", () => {
    const err = configError(() => parseEnv({ TARGET_REPO: "bad", MAX_FIXES_PER_NIGHT: "0", RUN_UNTIL: "25:00" }));
    const text = err.issues.join("\n");
    assert.match(text, /TARGET_REPO must look like owner\/repo/);
    assert.match(text, /SONAR_TOKEN is required/);
    assert.match(text, /SONAR_ORGANIZATION is required/);
    assert.match(text, /TARGET_SONAR_PROJECT_KEY is required/);
    assert.match(text, /MAX_FIXES_PER_NIGHT must be an integer >= 1/);
    assert.match(text, /RUN_UNTIL must be HH:MM/);
  });

  it("treats blank values as missing", () => {
    assert.match(configError(() => parseEnv({ ...GOOD_ENV, SONAR_TOKEN: "  " })).message, /SONAR_TOKEN is required/);
  });

  it("rejects non-numeric and fractional integers, bad URLs and http webhooks", () => {
    assert.match(configError(() => parseEnv({ ...GOOD_ENV, TIRION_TIMEOUT_SECONDS: "9x" })).message, /TIRION_TIMEOUT_SECONDS/);
    assert.match(configError(() => parseEnv({ ...GOOD_ENV, MAX_FILES_PER_FIX: "1.5" })).message, /MAX_FILES_PER_FIX/);
    assert.match(configError(() => parseEnv({ ...GOOD_ENV, SONAR_HOST_URL: "sftp://x" })).message, /SONAR_HOST_URL/);
    // The insecure URL is the input under test: the config must reject it.
    // eslint-disable-next-line sonarjs/no-clear-text-protocols
    assert.match(configError(() => parseEnv({ ...GOOD_ENV, MORNING_REPORT_WEBHOOK_URL: "http://x" })).message, /WEBHOOK/);
  });
});

describe("parseRunUntil", () => {
  it("accepts HH:MM only", () => {
    assert.deepEqual(parseRunUntil("07:00"), { hour: 7, minute: 0 });
    assert.deepEqual(parseRunUntil("23:59"), { hour: 23, minute: 59 });
    assert.equal(parseRunUntil("24:00"), null);
    assert.equal(parseRunUntil("07:60"), null);
    assert.equal(parseRunUntil("7"), null);
  });
});

describe("loadDotEnv", () => {
  it("loads the file when present and reports whether it did", () => {
    const loaded: string[] = [];
    assert.equal(loadDotEnv(".env", { exists: () => true, load: (p) => loaded.push(p) }), true);
    assert.deepEqual(loaded, [".env"]);
    assert.equal(loadDotEnv(".env", { exists: () => false, load: () => assert.fail("must not load") }), false);
  });
});

describe("config/*.json", () => {
  it("rule-tiers.json is valid and keeps careful rules out of auto", () => {
    const tiers = parseRuleTiers(readJson("rule-tiers.json"));
    assert.equal(Object.keys(tiers.auto).length, 4);
    assert.equal(Object.keys(tiers.careful).length, 7);
    assert.ok(!("$comment" in tiers.auto));
    assert.deepEqual(tiers.reportOnly.patterns, ["jssecurity:*"]);
    assert.ok(tiers.skipPathPatterns.includes("**/node_modules/**"));
  });

  it("verify.json is valid", () => {
    const v = parseVerifyConfig(readJson("verify.json"));
    assert.match(v.install, /^npm ci/);
    assert.equal(v.timeoutSeconds, 600);
    assert.deepEqual(v.overrides["frontend"], ["npm run lint", "npm run build"]);
  });

  it("local-gate.json maps S6853 and marks S9383 as having no local rule", () => {
    const g = parseLocalGateConfig(readJson("local-gate.json"));
    assert.deepEqual(g.ruleMap["javascript:S6853"], ["jsx-a11y/label-has-associated-control"]);
    assert.deepEqual(g.ruleMap["javascript:S9383"], []);
  });

  it("rejects malformed tiers", () => {
    assert.throws(() => parseRuleTiers([]), ConfigError);
    assert.throws(() => parseRuleTiers({ auto: { a: 1 }, careful: {}, reportOnly: {} }), ConfigError);
    assert.throws(() => parseRuleTiers({ auto: {}, careful: {}, reportOnly: 3 }), ConfigError);
    assert.match(
      configError(() => parseRuleTiers({ auto: { "x:S1": "a" }, careful: { "x:S1": "b" }, reportOnly: {} })).message,
      /both auto and careful/,
    );
  });

  it("rejects malformed verify and local-gate configs", () => {
    assert.throws(() => parseVerifyConfig(null), ConfigError);
    assert.match(configError(() => parseVerifyConfig({ install: "", timeoutSeconds: 0 })).message, /install must be a non-empty/);
    assert.match(
      configError(() => parseVerifyConfig({ install: "a", installFallback: "b", timeoutSeconds: 1, overrides: { x: [] } })).message,
      /at least one command/,
    );
    assert.throws(() => parseVerifyConfig({ install: "a", installFallback: "b", timeoutSeconds: 1, overrides: 5 }), ConfigError);
    assert.throws(() => parseLocalGateConfig("x"), ConfigError);
    assert.throws(() => parseLocalGateConfig({}), ConfigError);
    assert.throws(() => parseLocalGateConfig({ ruleMap: { a: "b" } }), ConfigError);
  });
});

describe("loadConfig", () => {
  it("loads the real config files with an injected env", () => {
    const cfg = loadConfig({ rootDir: ROOT, env: GOOD_ENV });
    assert.equal(cfg.env.targetRepo, "nk1044/Vercel_Clone");
    assert.ok(cfg.ruleTiers.auto["javascript:S6853"]);
    assert.ok(cfg.localGate.ruleMap["javascript:S5689"]);
  });

  it("names the file that cannot be read or parsed", () => {
    const err = configError(() =>
      loadConfig({
        rootDir: "/x",
        env: GOOD_ENV,
        readFile: (p) => {
          if (p.endsWith("verify.json")) return "{ not json";
          return readFileSync(join(ROOT, "config", p.split("/").pop() ?? ""), "utf8");
        },
      }),
    );
    assert.match(err.message, /verify\.json: cannot read or parse JSON/);
  });

  it("fails on a missing env before touching anything else", () => {
    assert.throws(() => loadConfig({ rootDir: ROOT, env: {} }), ConfigError);
  });
});
