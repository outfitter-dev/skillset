import { describe, expect, test } from "bun:test";

import { parseLintPolicy, policyRules } from "@skillset/schema";
import type { LintPolicy, LintUnitSource } from "@skillset/schema";

import { comparePolicies, orderPolicyLayers, originChain, possibleSettings, rulesFor, settingFor, summarizePolicy } from "../policy";

const ROOT = "root.yaml";
const LINES = "skill/body-lines";
const EVALS = "eval/skill-coverage";

type Files = Readonly<Record<string, Omit<LintPolicy, "version">>>;

/** Files refer to each other as `./name`, all in one directory. */
const resolve = (files: Files) => {
  const source = (path: string) => ({ path, policy: parseLintPolicy({ ...files[path], version: 1 }, policyRules) });
  return orderPolicyLayers(source(ROOT), (reference) => Promise.resolve(source(reference.slice("./".length))));
};

const layersOf = async (files: Files) =>
  (await resolve(files)).map(({ origin }) => origin.kind === "preset" ? origin.name : origin.path);

const skill = (name: string): LintUnitSource => ({ draft: false, id: `skill:${name}`, kind: "skill", path: `skills/${name}/SKILL.md` });
const from = (path: string, override?: number) => ({ kind: "policy" as const, ...(override === undefined ? {} : { override }), path });

describe("extends", () => {
  test("parents come left to right, each after its own, and a shared ancestor once", async () => {
    expect(await layersOf({
      [ROOT]: { extends: ["./left.yaml", "./right.yaml"] },
      "base.yaml": { extends: ["strict"] },
      "left.yaml": { extends: ["./base.yaml"] },
      "right.yaml": { extends: ["strict", "./base.yaml"] },
    })).toEqual(["strict", "base.yaml", "left.yaml", "right.yaml", ROOT]);
  });

  test("a shared ancestor does not undo the parent that came before it", async () => {
    const policy = await resolve({
      [ROOT]: { extends: ["./left.yaml", "./right.yaml"] },
      "base.yaml": { rules: { [LINES]: { max: 1 } } },
      "left.yaml": { extends: ["./base.yaml"], rules: { [LINES]: { max: 2 } } },
      "right.yaml": { extends: ["./base.yaml"] },
    });
    expect(settingFor(policy, LINES)).toMatchObject({ max: 2, origins: { max: from("left.yaml") } });
  });

  test("the last parent wins a collision, one option at a time", async () => {
    const policy = await resolve({
      [ROOT]: { extends: ["./left.yaml", "./right.yaml"] },
      "left.yaml": { rules: { [LINES]: { max: 5, severity: "error" } } },
      "right.yaml": { rules: { [LINES]: { max: 9 } } },
    });
    expect(settingFor(policy, LINES)).toEqual({
      max: 9,
      origins: { max: from("right.yaml"), severity: from("left.yaml") },
      severity: "error",
    });
  });

  test("a cycle and an unknown preset are errors that name the files", async () => {
    await expect(layersOf({ [ROOT]: { extends: ["./a.yaml"] }, "a.yaml": { extends: ["./b.yaml"] }, "b.yaml": { extends: ["./a.yaml"] } }))
      .rejects.toThrow("a.yaml extends b.yaml extends a.yaml, which is a cycle");
    await expect(layersOf({ [ROOT]: { extends: ["./root.yaml"] } })).rejects.toThrow("root.yaml extends root.yaml");
    for (const name of ["recommended", "toString", "team.yaml"]) {
      await expect(layersOf({ [ROOT]: { extends: [name] } })).rejects.toThrow(`root.yaml extends "${name}", which is not a preset; expected lean, portable, strict, or a path`);
    }
  });
});

describe("rule settings", () => {
  test("off keeps the limit it inherited, and turning the rule on again uses it", async () => {
    const files = { "base.yaml": { rules: { [LINES]: { max: 40, severity: "error" } } }, "off.yaml": { extends: ["./base.yaml"], rules: { [LINES]: "off" } } } as const;
    const off = await resolve({ ...files, [ROOT]: { extends: ["./off.yaml"], rules: { [LINES]: { max: 50 } } } });
    expect(settingFor(off, LINES)).toMatchObject({ max: 50, severity: "off" });
    const on = await resolve({ ...files, [ROOT]: { extends: ["./off.yaml"], rules: { [LINES]: "warning" } } });
    expect(settingFor(on, LINES)).toEqual({ max: 40, origins: { max: from("base.yaml"), severity: from(ROOT) }, severity: "warning" });
  });

  test("overrides follow their own file's rules in order, and a later file replaces both", async () => {
    const base = {
      overrides: [
        { files: ["skills/**"], rules: { [LINES]: { max: 20 } } },
        { exclude: ["skills/b/"], files: ["skills/{a,b}/**"], rules: { [LINES]: { max: 30, severity: "error" } } },
      ],
      rules: { [LINES]: { max: 10 } },
    } as const;
    const alone = await resolve({ [ROOT]: base });
    expect(settingFor(alone, LINES, skill("a").path)).toEqual({ max: 30, origins: { max: from(ROOT, 1), severity: from(ROOT, 1) }, severity: "error" });
    expect(settingFor(alone, LINES, skill("b").path)).toMatchObject({ max: 20, origins: { max: from(ROOT, 0), severity: { kind: "default" } } });
    expect(settingFor(alone, LINES, "other/SKILL.md").max).toBe(10);
    const extended = await resolve({ [ROOT]: { extends: ["./base.yaml"], rules: { [LINES]: { max: 99 } } }, "base.yaml": base });
    expect(settingFor(extended, LINES, skill("a").path)).toMatchObject({ max: 99, severity: "error" });
  });

  test("without a policy every rule has its default, and a unit lists only the rules that judge it", () => {
    const plugin: LintUnitSource = { draft: false, id: "plugin:p", kind: "plugin", path: "p/skillset.yaml" };
    expect(rulesFor([], plugin)).toEqual([
      { origins: { severity: { kind: "default" } }, ruleId: "plugin/discovery-budget", severity: "warning" },
      { max: 30, origins: { max: { kind: "default" }, severity: { kind: "default" } }, ruleId: "plugin/skill-count", severity: "warning" },
      ...(["grant-widened", "output-degraded", "output-unproven", "output-unsupported"] as const).map((name) => ({
        origins: { severity: { kind: "default" as const } }, ruleId: `workspace/${name}` as const, severity: "off" as const,
      })),
    ]);
  });

  test("only the workspace's own overrides are listed when unused", async () => {
    const unused = { files: ["nowhere/**"], rules: { [LINES]: "off" } } as const;
    const policy = await resolve({
      [ROOT]: { extends: ["./base.yaml"], overrides: [{ files: ["skills/**"], rules: { [LINES]: "off" } }, unused] },
      "base.yaml": { overrides: [unused] },
    });
    expect(summarizePolicy(policy, [skill("a")])).toEqual({ layers: [from("base.yaml"), from(ROOT)], unusedOverrides: [1] });
  });
});

describe("comparison", () => {
  const units = [skill("a"), skill("b")];
  const compare = async (before: Files, after: Files, over = units) =>
    comparePolicies(await resolve(before), await resolve(after), over);

  test("a draft is no reason to report a change, or to call an override used", async () => {
    const draft = { ...skill("c"), draft: true };
    const files = { [ROOT]: { overrides: [{ files: [draft.path], rules: { [LINES]: "off" } }] } } as const;
    expect(await compare({ [ROOT]: {} }, files, [...units, draft])).toEqual([]);
    expect(summarizePolicy(await resolve(files), [...units, draft]).unusedOverrides).toEqual([0]);
  });

  test("a changed extended policy shows its new severity and limit", async () => {
    const root = { [ROOT]: { extends: ["./team.yaml"] } };
    expect(await compare(
      { ...root, "team.yaml": { rules: { [LINES]: { max: 100 } } } },
      { ...root, "team.yaml": { rules: { [LINES]: { max: 80, severity: "error" } } } }
    )).toEqual([{
      after: { max: 80, origins: { max: from("team.yaml"), severity: from("team.yaml") }, severity: "error" },
      before: { max: 100, origins: { max: from("team.yaml"), severity: { kind: "default" } }, severity: "warning" },
      ruleId: LINES,
      units: ["skill:a", "skill:b"],
    }]);
  });

  test("a changed scope lists only the units it moves", async () => {
    const scoped = (files: string[]) => ({ [ROOT]: { overrides: [{ files, rules: { [EVALS]: "off" as const } }], rules: { [EVALS]: "warning" as const } } });
    expect(await compare(scoped(["skills/a/**"]), scoped(["skills/b/**"]))).toMatchObject([
      { after: { severity: "warning" }, before: { severity: "off" }, ruleId: EVALS, units: ["skill:a"] },
      { after: { severity: "off" }, before: { severity: "warning" }, ruleId: EVALS, units: ["skill:b"] },
    ]);
  });

  test("nothing is listed when only the origin or the limit of a rule that is off moves", async () => {
    expect(await compare({ [ROOT]: {} }, { [ROOT]: { rules: { [LINES]: { max: 500, severity: "warning" } } } })).toEqual([]);
    expect(await compare(
      { [ROOT]: { rules: { [LINES]: { max: 1, severity: "off" } } } },
      { [ROOT]: { rules: { [LINES]: { max: 2, severity: "off" } } } }
    )).toEqual([]);
    expect(await compare({ [ROOT]: {} }, { [ROOT]: { rules: { "plugin/discovery-budget": "error" } } })).toEqual([]);
  });

  test("a rule with no unit to judge still shows its change", async () => {
    expect(await compare({ [ROOT]: {} }, { [ROOT]: { rules: { [LINES]: "error" } } }, [])).toMatchObject([{ ruleId: LINES, units: [] }]);
  });
});

describe("every setting a rule can have", () => {
  test("is one for each combination of overrides, with the default when nothing sets it", async () => {
    const policy = await resolve({
      [ROOT]: {
        extends: ["./base.yaml"],
        overrides: [{ files: ["skills/a/"], rules: { [LINES]: { max: 9 } } }, { files: ["skills/b/"], rules: { [LINES]: "off" } }],
      },
      "base.yaml": { rules: { [LINES]: { max: 5, severity: "error" } } },
    });
    expect(possibleSettings(policy, LINES).map(({ max, severity }) => `${severity} ${max}`).toSorted()).toEqual(["error 5", "error 9", "off 5", "off 9"]);
    expect(possibleSettings(policy, EVALS)).toEqual([settingFor(policy, EVALS)]);
  });

  test("leaves out what a later override with the same files replaces", async () => {
    const files = ["skills/a/"];
    const policy = await resolve({
      [ROOT]: { overrides: [{ files, rules: { [LINES]: { max: 9, severity: "error" } } }, { files, rules: { [LINES]: "off" } }], rules: { [LINES]: { max: 5, severity: "warning" } } },
    });
    expect(possibleSettings(policy, LINES).map(({ max, severity }) => `${severity} ${max}`).toSorted()).toEqual(["off 5", "off 9", "warning 5", "warning 9"]);
  });

  test("a setting is traced through the files that led to it", async () => {
    const policy = await resolve({ [ROOT]: { extends: ["./left.yaml"] }, "left.yaml": { extends: ["strict"] } });
    expect(originChain(policy, { kind: "preset", name: "strict" })).toEqual([ROOT, "left.yaml", "strict"]);
    expect(originChain(policy, { kind: "default" })).toEqual([]);
  });
});
