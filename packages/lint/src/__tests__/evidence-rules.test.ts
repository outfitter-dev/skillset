import { describe, expect, test } from "bun:test";

import { parseLintPolicy, policyRules } from "@skillset/schema";
import type { LintObservation, LintUnitSource } from "@skillset/schema";

import { widenedAccess, widestAccess } from "../access";
import { runCapabilityRules } from "../capability-rules";
import type { LintAccess, LintAccessByUnit, LintLoss } from "../evidence";
import { canRun, orderPolicyLayers, settingFor } from "../policy";

const policy = (...lines: readonly [Record<string, unknown>]) =>
  orderPolicyLayers(
    { path: "skillset.lint.yaml", policy: parseLintPolicy({ version: 1, ...lines[0] }, policyRules) },
    (reference) => Promise.reject(new Error(`unexpected ${reference}`))
  );
const access = (change: Partial<LintAccess> = {}): LintAccess => ({ denials: [], grants: [], limits: [], ...change });
const unit = (name: string): LintUnitSource => ({ draft: false, id: `skill:${name}`, kind: "skill", path: `skills/${name}/SKILL.md` });
const WORKSPACE: LintUnitSource = { draft: false, id: "workspace", kind: "workspace", path: "skillset.yaml" };
const seen = <Value>(value: Value): LintObservation<Value> => ({ state: "observed", value });
const facts = { facts: [], references: { edges: [] }, units: [WORKSPACE, unit("a"), unit("b")] };

describe("presets", () => {
  test("lean tightens four limits and leaves severities alone", async () => {
    const lean = await policy({ extends: ["lean"] });
    for (const [ruleId, max] of [
      ["plugin/discovery-budget", 8000],
      ["plugin/skill-count", 20],
      ["skill/body-characters", 10_000],
      ["skill/description-budget", 400],
    ] as const) {
      expect(settingFor(lean, ruleId)).toMatchObject({ max, severity: "warning" });
    }
    expect(settingFor(lean, "skill/body-lines").origins.max).toEqual({ kind: "default" });
  });

  test("portable stops on unsupported output and warns about the rest", async () => {
    const portable = await policy({ extends: ["portable"] });
    expect(settingFor(portable, "workspace/output-unsupported").severity).toBe("error");
    expect(settingFor(portable, "workspace/output-degraded").severity).toBe("warning");
    expect(settingFor(portable, "workspace/output-unproven").severity).toBe("warning");
    expect(canRun(portable, "workspace/grant-widened")).toBe(false);
  });

  test("one override is enough for a rule to run", async () => {
    const some = await policy({ overrides: [{ files: ["skills/a/"], rules: { "workspace/grant-widened": "error" } }] });
    expect(canRun(some, "workspace/grant-widened")).toBe(true);
    expect(canRun([], "workspace/grant-widened")).toBe(false);
  });
});

describe("widened access", () => {
  const widens = (before: Partial<LintAccess>, after: Partial<LintAccess>) => widenedAccess(access(before), access(after));

  test.each([
    ["the whole tool", "Bash", "Bash(git push *)"],
    ["every tool", "*", "Bash"],
    ["a longer prefix", "Bash(git *)", "Bash(git push *)"],
    ["the older spelling of a prefix", "Bash(git:*)", "Bash(git *)"],
    ["the bare command", "Bash(git *)", "Bash(git)"],
    ["one tool of a server", "mcp__github", "mcp__github__search"],
    ["a server by its other spelling", "mcp__github__*", "mcp__github"],
    ["any server", "mcp__*", "mcp__github__search"],
  ])("%s covers it, and not the other way round unless they are equal", (_name, wide, narrow) => {
    expect(widens({ grants: [wide] }, { grants: [narrow] })).toEqual([]);
    const equal = ["Bash(git *)", "mcp__github"].includes(narrow);
    expect(widens({ grants: [narrow] }, { grants: [wide] })).toHaveLength(equal ? 0 : 1);
  });

  test.each([
    ["Bash(git *)", "Bash(github *)"],
    ["Bash(git * main)", "Bash(git push main)"],
    ["Read(src/*)", "Read(src/deep/file)"],
    ["mcp__git", "mcp__github__search"],
    ["Bash", "BashOutput"],
  ])("%s is not taken to cover %s", (before, after) => {
    expect(widens({ grants: [before] }, { grants: [after] })).toEqual([`now allows ${after}`]);
  });

  test("a dropped denial and a dropped limit widen, and a new one does not", () => {
    expect(widens({ denials: ["mcp__*", "Read"], limits: ["limited to reading"] }, { denials: ["Read"] }))
      .toEqual(["no longer denies mcp__*", "no longer limited to reading"]);
    expect(widens({}, { denials: ["mcp__*"], limits: ["limited to reading"] })).toEqual([]);
    expect(widens({ denials: ["Bash(rm *)"] }, { denials: ["Bash"] })).toEqual([]);
  });

  test("several files for one target allow what any of them allows", () => {
    expect(widestAccess(
      access({ denials: ["Bash", "Read"], grants: ["Edit"], limits: ["x", "y"] }),
      access({ denials: ["Bash(rm *)"], grants: ["Edit", "Write"], limits: ["y"] })
    )).toEqual({ denials: ["Bash(rm *)"], grants: ["Edit", "Write"], limits: ["y"], onlyGranted: false });
  });
});

describe("workspace/grant-widened", () => {
  const ruleId = "workspace/grant-widened";
  const at = (units: Record<string, Record<string, Partial<LintAccess>>>): LintObservation<LintAccessByUnit> =>
    seen(new Map(Object.entries(units).map(([name, targets]) => [
      `skill:${name}`,
      new Map(Object.entries(targets).map(([target, value]) => [target as "claude" | "codex", access(value)])),
    ])));
  const judge = async (before: LintObservation<LintAccessByUnit>, after: LintObservation<LintAccessByUnit>) => {
    const { coverage, findings } = runCapabilityRules(facts, await policy({ rules: { [ruleId]: "error" } }), { access: { after, before } });
    return { coverage: coverage.find((entry) => entry.ruleId === ruleId), findings };
  };

  test("reports each target's change once, at the unit", async () => {
    const { coverage, findings } = await judge(
      at({ a: { claude: { limits: ["x"] }, codex: { limits: ["x"] } }, b: { claude: { grants: ["Read"] } } }),
      at({ a: { claude: {}, codex: {} }, b: { claude: { grants: ["Read"] } } })
    );
    expect(findings).toMatchObject([{
      message: "claude, codex: no longer x",
      owners: ["skill:a"],
      range: { path: "skills/a/SKILL.md" },
      severity: "error",
      targets: ["claude", "codex"],
    }]);
    expect(coverage).toMatchObject({ evaluated: 2, skipped: [], state: "ran" });
  });

  test("a unit or a target that is new has nothing to compare with, and says so", async () => {
    const { coverage, findings } = await judge(at({ a: { claude: {} } }), at({ a: { claude: {}, codex: { grants: ["*"] } }, b: { claude: { grants: ["*"] } } }));
    expect(findings).toEqual([]);
    expect(coverage).toMatchObject({
      evaluated: 1,
      skipped: [{ reason: "absent", targets: ["codex"], unit: "skill:a" }, { reason: "absent", unit: "skill:b" }],
    });
  });

  test("is incomplete when either side is unknown, and does not apply without a baseline", async () => {
    const unknown = { reason: "no such commit", state: "unavailable" } as const;
    for (const [before, after] of [[unknown, at({})], [at({}), unknown]] as const) {
      expect((await judge(before, after)).coverage).toMatchObject({ skipped: [{ detail: "no such commit", reason: "unavailable" }], state: "incomplete" });
    }
    const { coverage } = runCapabilityRules(facts, await policy({ rules: { [ruleId]: "error" } }));
    expect(coverage.find((entry) => entry.ruleId === ruleId)?.state).toBe("not-applicable");
  });
});

describe("output loss", () => {
  const loss = (change: Partial<LintLoss>): LintLoss => ({
    featureId: "hooks", path: "skills/a/SKILL.md", reason: "no such event", ruleId: "workspace/output-unsupported", unit: "skill:a", ...change,
  });

  test("keeps the three kinds apart, and joins the targets of one loss", async () => {
    const { findings } = runCapabilityRules(facts, await policy({ extends: ["portable"] }), {
      losses: seen([
        loss({ target: "codex" }),
        loss({ target: "claude" }),
        loss({ reason: "approximated", ruleId: "workspace/output-degraded", target: "codex", unit: "workspace" }),
        loss({ reason: "recorded only", ruleId: "workspace/output-unproven", unit: "skill:b" }),
      ]),
    });
    expect(findings.map(({ message, owners, ruleId, severity }) => [ruleId, severity, owners, message]).toSorted()).toEqual([
      ["workspace/output-degraded", "warning", ["workspace"], "codex: approximated"],
      ["workspace/output-unproven", "warning", ["skill:b"], "recorded only"],
      ["workspace/output-unsupported", "error", ["skill:a"], "claude, codex: no such event"],
    ]);
  });

  test("an override exempts one unit, and the rule still runs for the rest", async () => {
    const exempt = await policy({ extends: ["portable"], overrides: [{ files: ["skills/a/"], rules: { "workspace/output-unsupported": "off" } }] });
    const { coverage, findings } = runCapabilityRules(facts, exempt, { losses: seen([loss({}), loss({ unit: "skill:b" })]) });
    expect(findings).toMatchObject([{ owners: ["skill:b"] }]);
    expect(coverage.find(({ ruleId }) => ruleId === "workspace/output-unsupported")).toMatchObject({
      evaluated: 2,
      skipped: [{ reason: "disabled", unit: "skill:a" }],
      state: "ran",
    });
  });

  test("is incomplete without render results, and does not run by default", async () => {
    const { coverage } = runCapabilityRules(facts, await policy({ extends: ["portable"] }));
    expect(coverage.find(({ ruleId }) => ruleId === "workspace/output-unsupported")?.state).toBe("incomplete");
    const byDefault = runCapabilityRules(facts, [], { losses: seen([loss({})]) });
    expect(byDefault.findings).toEqual([]);
  });
});

test("planted FOR-77 fault 3", () => {
  expect(1).toBe(2);
});
