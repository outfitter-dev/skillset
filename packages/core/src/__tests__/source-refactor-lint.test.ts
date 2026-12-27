/* eslint-disable unicorn/import-style -- Named path helpers keep assertions compact. */

import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { lintWorkspace } from "../lint-operation";
import { loadLintPolicy } from "../lint-policy-files";
import { loadBuildGraph } from "../resolver";
import { applySourceRefactor, planSourceRefactor } from "../source-refactor";
import type { SourceRefactorLint, SourceRefactorLintProblem } from "../source-refactor";
import { compareRefactorLint } from "../source-refactor-lint";
import { sourcePlanHash } from "../source-plan-hash";
import { EXTRACT, FOLD, GEARS_BODY, GEARS_DESCRIPTION, SKILLS, WHEEL_BODY, WHEEL_DESCRIPTION, skill, workshop, write } from "./source-refactor-fixture";

const POLICY = "skillset.lint.yaml";
const WHEEL = `${SKILLS}/true-wheel/SKILL.md`;
const GEARS = `${SKILLS}/tune-gears/SKILL.md`;

const compared = (lint: SourceRefactorLint) => {
  if (lint.state !== "compared") throw new Error(`lint was not compared: ${lint.reason}`);
  return lint;
};
const named = (problem: SourceRefactorLintProblem): string =>
  "ruleId" in problem ? `${problem.ruleId} ${problem.range?.path ?? ""}` : problem.code;

async function lintNow(root: string) {
  const policy = await loadLintPolicy(root);
  return lintWorkspace(await loadBuildGraph(root), policy === undefined ? {} : { policy });
}

describe("lint findings in a refactor plan", () => {
  test("a fold removes the findings of the skill it folds, and the preview says what lint says after the write", async () => {
    const root = await workshop({ [POLICY]: "version: 1\nrules:\n  skill/body-characters: { max: 50 }\n  skill/description-budget: { max: 10 }\n" });
    const before = await lintNow(root);
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    const lint = compared(plan.lint);
    expect(plan.state).toBe("ready");
    expect(lint.added.map(named)).toEqual([]);
    expect(lint.changed).toEqual([]);
    expect(lint.removed.map(named)).toContain(`skill/description-budget ${WHEEL}`);
    expect(lint.incomplete).toEqual([]);

    await applySourceRefactor({ ...FOLD, reviewed: plan.digest, rootPath: root });
    const after = await lintNow(root);
    expect(after.findings).toHaveLength(before.findings.length + lint.added.length - lint.removed.length);
    expect(after.findings.filter(({ range }) => range?.path === WHEEL)).toEqual([]);
  });

  test("an extract adds the findings of the skill it makes", async () => {
    const root = await workshop({ [POLICY]: "version: 1\nrules:\n  skill/description-budget: { max: 10, severity: error }\n" });
    const fold = await planSourceRefactor({ ...FOLD, rootPath: root });
    await applySourceRefactor({ ...FOLD, reviewed: fold.digest, rootPath: root });
    const extract = await planSourceRefactor({ ...EXTRACT, rootPath: root });
    const lint = compared(extract.lint);
    expect(lint.added.map(named)).toEqual([`skill/description-budget ${WHEEL}`]);
    expect(lint.removed).toEqual([]);
    // An error lint would report is shown, and does not refuse the plan.
    expect(lint.added[0]?.severity).toBe("error");
    expect(extract.state).toBe("ready");
  });

  test("the policy decides, so a path override for the new home counts", async () => {
    const files = { [WHEEL]: skill("true-wheel", WHEEL_DESCRIPTION, WHEEL_BODY), [GEARS]: skill("tune-gears", GEARS_DESCRIPTION, GEARS_BODY) };
    const off = await workshop({ ...files, [POLICY]: `version: 1\nrules:\n  skill/description-budget: { max: 10 }\noverrides:\n  - files: ["${SKILLS}/true-wheel/"]\n    rules: { skill/description-budget: "off" }\n` });
    const lint = compared((await planSourceRefactor({ ...FOLD, rootPath: off })).lint);
    expect(lint.removed.map(named)).not.toContain(`skill/description-budget ${WHEEL}`);
  });

  test("a policy lint cannot read leaves the rest of the plan and says why", async () => {
    const root = await workshop({ [POLICY]: "version: 1\nrules: { skill/typo: off }\n" });
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.lint).toMatchObject({ reason: expect.stringContaining(`"skill/typo"`), state: "unavailable" });
    expect(plan.state).toBe("ready");
    expect(plan.context).not.toEqual([]);
  });

  test("a file in the way of the output refuses the write and keeps the comparison", async () => {
    const root = await workshop({ [POLICY]: "version: 1\nrules:\n  skill/description-budget: { max: 10 }\n" });
    await write(root, { ".claude/skills/tune-gears/references/true-wheel.md": "Written by hand.\n" });
    const plan = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect(plan.refusals.map(({ code }) => code)).toContain("isolated-compile");
    expect(compared(plan.lint).removed.map(named)).toContain(`skill/description-budget ${WHEEL}`);
  });

  test("the digest covers the findings, is the same on every run, and names no temporary path", async () => {
    const root = await workshop({ [POLICY]: "version: 1\nrules:\n  skill/description-budget: { max: 10 }\n" });
    const first = await planSourceRefactor({ ...FOLD, rootPath: root });
    expect((await planSourceRefactor({ ...FOLD, rootPath: root })).digest).toBe(first.digest);
    expect(JSON.stringify(first.lint)).not.toContain("skillset-source-rename-");
    await write(root, { [POLICY]: "version: 1\nrules:\n  skill/description-budget: { max: 11, severity: error }\n" });
    expect((await planSourceRefactor({ ...FOLD, rootPath: root })).digest).not.toBe(first.digest);
    await rm(join(root, POLICY));
    expect(compared((await planSourceRefactor({ ...FOLD, rootPath: root })).lint).removed).toEqual([]);
  });
});

describe("matching findings before and after", () => {
  async function reported() {
    const report = await lintNow(await workshop({ [POLICY]: "version: 1\nrules:\n  skill/description-budget: { max: 10 }\n" }));
    const finding = report.findings.find(({ range, ruleId }) => ruleId === "skill/description-budget" && range?.path === GEARS);
    if (finding === undefined) throw new Error("the fixture has no finding to match");
    const on = (...sets: readonly (typeof finding.targets)[]) => ({
      ...report,
      findings: sets.map((targets) => ({ ...finding, ...(targets === undefined ? {} : { targets }) })),
      unrecognized: [],
    });
    return { on };
  }
  const targets = (problem: SourceRefactorLintProblem) => ("ruleId" in problem ? problem.targets : undefined);

  test("a finding that reaches more targets, or fewer, is one that changed", async () => {
    const { on } = await reported();
    const wider = compared(compareRefactorLint(on(["codex"]), on(["claude", "codex"])));
    expect({ added: wider.added, removed: wider.removed }).toEqual({ added: [], removed: [] });
    expect(wider.changed.map(({ after, before }) => [targets(before), targets(after)])).toEqual([[["codex"], ["claude", "codex"]]]);
    expect(compared(compareRefactorLint(on(["claude", "codex"]), on(["codex"]))).changed).toHaveLength(1);
  });

  test("of two findings that could have spread, the one that says the same did, in any order", async () => {
    const { on } = await reported();
    const say = (report: ReturnType<typeof on>, ...messages: readonly string[]) => ({
      ...report,
      findings: report.findings.map((finding, index) => ({ ...finding, message: messages[index] ?? finding.message })),
    });
    const after = say(on(["claude", "codex"]), "two");
    for (const before of [say(on(["claude"], ["codex"]), "one", "two"), say(on(["codex"], ["claude"]), "two", "one")]) {
      const lint = compared(compareRefactorLint(before, after));
      expect(lint.changed.map(({ before: { message } }) => message)).toEqual(["two"]);
      expect(lint.removed.map(({ message }) => message)).toEqual(["one"]);
      expect(lint.added).toEqual([]);
    }
  });

  test("findings that a rule reports for each target stay apart", async () => {
    const { on } = await reported();
    const other = compared(compareRefactorLint(on(["codex"]), on(["claude"])));
    expect([other.added.map(targets), other.changed, other.removed.map(targets)]).toEqual([[["claude"]], [], [["codex"]]]);
    const both = compared(compareRefactorLint(on(["codex"]), on(["claude"], ["codex"])));
    expect([both.added.map(targets), both.changed, both.removed]).toEqual([[["claude"]], [], []]);
  });
});

describe("the plan hash", () => {
  test("counts the bytes of every file, whatever kind of array holds them", () => {
    const plan = (content: Uint8Array, path = "a") => sourcePlanHash({ files: [{ content, path }] });
    const bytes = new Uint8Array([1, 2, 3]);
    expect(plan(bytes)).toBe(plan(Buffer.from([1, 2, 3])));
    expect(plan(bytes)).not.toBe(plan(new Uint8Array([1, 2, 4])));
    expect(plan(bytes)).not.toBe(plan(new Uint8Array([1, 2, 3, 0])));
    expect(plan(bytes)).not.toBe(plan(bytes, "b"));
  });
});
