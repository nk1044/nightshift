import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LABEL_CAREFUL, LABEL_GATE_FAILED, LABEL_READY, decideGate } from "../src/domain/gate-decision.ts";

const S6853 = ["jsx-a11y/label-has-associated-control"];

describe("decideGate", () => {
  it("auto + target rule gone + no regression → ready", () => {
    const d = decideGate({ tier: "auto", ruleKey: "javascript:S6853", mappedRules: S6853, before: { [S6853[0]!]: 2 }, after: {} });
    assert.equal(d.passed, true);
    assert.equal(d.confirmation, "local");
    assert.deepEqual(d.labels, [LABEL_READY]);
  });

  it("careful + pass → careful-review ONLY, never ready", () => {
    const d = decideGate({
      tier: "careful",
      ruleKey: "javascript:S8786",
      mappedRules: ["sonarjs/super-linear-regex"],
      before: { "sonarjs/super-linear-regex": 1 },
      after: {},
    });
    assert.equal(d.passed, true);
    assert.deepEqual(d.labels, [LABEL_CAREFUL]);
    assert.ok(!d.labels.includes(LABEL_READY));
  });

  it("fails when the target rule still fires with the same count", () => {
    const d = decideGate({ tier: "auto", ruleKey: "javascript:S6853", mappedRules: S6853, before: { [S6853[0]!]: 1 }, after: { [S6853[0]!]: 1 } });
    assert.equal(d.passed, false);
    assert.deepEqual(d.labels, [LABEL_GATE_FAILED]);
    assert.match(d.reasons.join(" "), /still fires/);
  });

  it("one fewer hit of the target rule counts as fixed (one issue per PR)", () => {
    const d = decideGate({ tier: "auto", ruleKey: "javascript:S6853", mappedRules: S6853, before: { [S6853[0]!]: 2 }, after: { [S6853[0]!]: 1 } });
    assert.equal(d.passed, true);
  });

  it("fails when the issue was not reproduced locally before the fix", () => {
    const d = decideGate({ tier: "auto", ruleKey: "javascript:S6853", mappedRules: S6853, before: {}, after: {} });
    assert.equal(d.passed, false);
    assert.match(d.reasons.join(" "), /did not reproduce/);
  });

  it("fails when any other rule fires more often (regression)", () => {
    const d = decideGate({
      tier: "auto",
      ruleKey: "javascript:S6853",
      mappedRules: S6853,
      before: { [S6853[0]!]: 1, "sonarjs/no-ignored-return": 1 },
      after: { "sonarjs/no-ignored-return": 2 },
    });
    assert.equal(d.passed, false);
    assert.match(d.reasons.join(" "), /sonarjs\/no-ignored-return fires more often/);
  });

  it("a rule that appears only after the fix is a regression", () => {
    const d = decideGate({ tier: "auto", ruleKey: "javascript:S6853", mappedRules: S6853, before: { [S6853[0]!]: 1 }, after: { "(parse-error)": 1 } });
    assert.equal(d.passed, false);
  });

  it("a rule that fires fewer times is not a regression", () => {
    const d = decideGate({
      tier: "auto",
      ruleKey: "javascript:S6853",
      mappedRules: S6853,
      before: { [S6853[0]!]: 1, "sonarjs/cognitive-complexity": 3 },
      after: { "sonarjs/cognitive-complexity": 2 },
    });
    assert.equal(d.passed, true);
  });

  it("an unmapped rule passes on the Fixer's verify step and says SonarQube confirms on merge", () => {
    const d = decideGate({ tier: "auto", ruleKey: "docker:S6500", mappedRules: [], before: {}, after: {} });
    assert.equal(d.passed, true);
    assert.equal(d.confirmation, "on_merge");
    assert.deepEqual(d.labels, [LABEL_READY]);
    assert.match(d.reasons.join(" "), /confirmed by SonarQube on merge/);
  });

  it("an unmapped rule still fails on a regression", () => {
    const d = decideGate({ tier: "careful", ruleKey: "javascript:S9383", mappedRules: [], before: { "sonarjs/x": 0 }, after: { "sonarjs/x": 1 } });
    assert.equal(d.passed, false);
    assert.deepEqual(d.labels, [LABEL_GATE_FAILED, LABEL_CAREFUL]);
  });

  it("sums several mapped rules for the target (S6848 maps to three)", () => {
    const mapped = ["jsx-a11y/no-static-element-interactions", "jsx-a11y/click-events-have-key-events"];
    const d = decideGate({
      tier: "auto",
      ruleKey: "typescript:S6848",
      mappedRules: mapped,
      before: { [mapped[0]!]: 1, [mapped[1]!]: 1 },
      after: { [mapped[1]!]: 1 },
    });
    assert.equal(d.passed, true);
  });
});
