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
