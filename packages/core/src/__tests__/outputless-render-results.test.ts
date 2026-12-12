import { expect, test } from "bun:test";

import { renderResultsForLock } from "../build";
import type { SkillsetRenderResult } from "../render-result";
import { targetRecord } from "../targets";

const missing: SkillsetRenderResult = {
  destination: "skill",
  featureId: "standalone-skills",
  policy: "unsupported:warn",
  reason: "Outside the destination format.",
  schema: "skillset-render-result@2",
  sourceUnit: "skill:demo",
  status: "unsupported",
};

const lock = (outputRoot: string) => ({
  items: [],
  outputRoot,
  target: "workspace",
});

test("an omitted skill belongs to the resolved root of its provider", () => {
  const skill = { ...missing, target: "codex" } as const;
  const roots = targetRecord((target) => `dist/${target}-skills`);
  const isolated = ".skillset/cache/latest/dist/codex-skills/skillset.lock";
  expect(
    renderResultsForLock(isolated, lock(roots.codex), [skill], roots)
  ).toEqual([skill]);
  for (const root of ["archive/skills", ".agents/skills", roots.claude]) {
    expect(
      renderResultsForLock(`${root}/skillset.lock`, lock(root), [skill], roots)
    ).toEqual([]);
  }
});

test("the Agent Skills standard has its own fixed logical root", () => {
  const skill = { ...missing, standardProfile: "agent-skills" } as const;
  const outcomes = [skill, { ...missing, target: "cursor" } as const];
  const shared = ".agents/skills";
  expect(
    renderResultsForLock(`${shared}/skillset.lock`, lock(shared), outcomes)
  ).toEqual([skill]);
  expect(
    renderResultsForLock(
      "archive/skills/skillset.lock",
      lock("archive/skills"),
      outcomes
    )
  ).toEqual([]);
});

test("a directory named agents does not own omitted workspace agents", () => {
  const agent = {
    ...missing,
    destination: "agent",
    featureId: "project-agents",
    sourceUnit: "agent:review",
    target: "codex",
  } as const;
  expect(renderResultsForLock("skillset.lock", lock("."), [agent])).toEqual([
    agent,
  ]);
  const archive = "archive/agents";
  expect(
    renderResultsForLock(`${archive}/skillset.lock`, lock(archive), [agent])
  ).toEqual([]);
});

test("a plugin-shaped path alone cannot claim the plugin's omission", () => {
  const skill = {
    ...missing,
    featureId: "plugin-skills",
    sourceUnit: "plugin.demo.skill:review",
    target: "claude",
  } as const;
  const mimic = "plugins/demo/archive";
  expect(
    renderResultsForLock(`${mimic}/skillset.lock`, lock(mimic), [skill])
  ).toEqual([]);
  const owner = {
    ...lock("bundle"),
    items: [{ kind: "plugin", name: "demo" }],
  };
  expect(renderResultsForLock("bundle/skillset.lock", owner, [skill])).toEqual([
    skill,
  ]);
});

test("a plugin skill owns its own omissions, not sibling skills or package features", () => {
  const review = {
    ...missing,
    featureId: "plugin-skills",
    sourceUnit: "plugin.demo.skill:review",
    target: "codex",
  } as const;
  const bin = {
    ...review,
    destination: "bin",
    featureId: "plugin-bin",
    policy: "default",
    sourceUnit: "plugin.demo.feature:bin",
    status: "intentionally_skipped",
  } as const;
  const skills = {
    ...lock(".agents/skills"),
    items: [{ kind: "plugin-skill", name: "review", plugin: "demo" }],
  };
  const outcomes = [
    review,
    { ...review, sourceUnit: "plugin.demo.skill:other" },
    { ...review, sourceUnit: "plugin.another.skill:review" },
    bin,
  ];
  expect(
    renderResultsForLock(".agents/skills/skillset.lock", skills, outcomes)
  ).toEqual([review]);
});
