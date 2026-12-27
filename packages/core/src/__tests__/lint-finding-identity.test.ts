import { expect, test } from "bun:test";

import type { LintFinding } from "@skillset/schema";

import { findingsByIdentity } from "../lint-finding-identity";

const finding = (change: Partial<LintFinding>): LintFinding => ({
  code: "skill/bundle-link-missing",
  message: "references/one.md is missing",
  owners: ["skill:a"],
  phase: "source",
  ruleId: "skill/bundle-link-missing",
  scope: "skill",
  severity: "error",
  ...change,
});
const keys = (...findings: readonly LintFinding[]): readonly string[] => [...findingsByIdentity(findings).keys()];

test("a finding keeps its identity when its value, file or severity changes", () => {
  const size = finding({ actual: 10, message: "body is 10 characters", range: { path: "a.md" } });
  expect(keys({ ...size, actual: 12, message: "body is 12 characters", range: { path: "b.md" }, severity: "warning" })).toEqual(keys(size));
});

test("findings that measure nothing are told apart by what they say, and equal ones by their order", () => {
  const one = finding({});
  const two = finding({ message: "references/two.md is missing" });
  expect(new Set(keys(one, two, one)).size).toBe(3);
  expect(keys(two, one)).toEqual(expect.arrayContaining([...keys(two), ...keys(one)]));
});

test("a finding with a limit keeps its identity when it is over on other targets", () => {
  const size = finding({ actual: 12, targets: ["claude"], threshold: { max: 10, unit: "characters" } });
  expect(keys({ ...size, actual: 20, targets: ["claude", "codex"] })).toEqual(keys(size));
  expect(keys({ ...size, owners: ["skill:b"] })).not.toEqual(keys(size));
});

test("a package rule without a limit keeps its identity when what it measured changes", () => {
  const packaged = finding({ code: "team/small", message: "Small: file count is 2", ruleId: "team/small", targets: ["claude"] });
  expect(keys({ ...packaged, message: "Small: file count is 1", targets: ["codex"] })).toEqual(keys(packaged));
});

test("other findings are told apart by their targets", () => {
  const loss = finding({ code: "workspace/output-degraded", ruleId: "workspace/output-degraded", targets: ["claude"] });
  expect(keys({ ...loss, targets: ["codex"] })).not.toEqual(keys(loss));
});
