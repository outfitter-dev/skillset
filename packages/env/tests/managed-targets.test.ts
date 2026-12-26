import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";

import { T3_PROJECT_PATH } from "../src/adapters/t3code";
import { WORKTREEINCLUDE_PATH } from "../src/surfaces/worktreeinclude";
import type { Target } from "../src/config/schema";
import { apply, check, doctor } from "../src/pipeline";
import type { SourceInput } from "../src/pipeline-types";
import { parseToml } from "../src/toml";
import { unwrap } from "./support/cursor-adapter";
import { sandbox } from "./support/pipeline";

const T3_SOURCE = `version = 1\ntargets = ["t3code"]\n[setup]\nrun = ["./scripts/bootstrap.sh"]\n`;
const BB_SOURCE = `version = 1\ntargets = ["bb"]\n[setup]\nrun = ["./scripts/bootstrap.sh"]\n`;
const CLIMB_TARGETS: readonly Target[] = ["claude", "codex", "bb", "cursor"];

const input = (
  source: string,
  managedTargets?: readonly Target[]
): SourceInput => ({
  source,
  value: parseToml(source),
  ...(managedTargets === undefined ? {} : { managedTargets }),
});

/** A sandbox holding the managed `t3.json` that a T3 Code apply writes. */
const withManagedT3 = () => {
  const sb = sandbox(true);
  unwrap(apply(sb.repo, sb.env, input(T3_SOURCE)));
  const t3Path = nodePath.join(sb.repo, T3_PROJECT_PATH);
  return { sb, t3: readFileSync(t3Path, "utf-8"), t3Path };
};

describe("managed targets limit retirement", () => {
  test("without a list, an unselected target's managed file is still retired", () => {
    const { sb } = withManagedT3();
    try {
      const checked = check(sb.repo, sb.env, input(BB_SOURCE));
      const errors = checked.ok
        ? checked.value.report.refusals
        : checked.errors;
      expect(errors.join("\n")).toContain(T3_PROJECT_PATH);
    } finally {
      sb.cleanup();
    }
  });

  test("check, apply and doctor leave a target outside the list alone", () => {
    const { sb, t3, t3Path } = withManagedT3();
    try {
      const scoped = input(BB_SOURCE, CLIMB_TARGETS);
      const checked = unwrap(check(sb.repo, sb.env, scoped));
      expect(checked.report.refusals).toEqual([]);
      expect(checked.writes.map((w) => w.path)).not.toContain(T3_PROJECT_PATH);

      const applied = unwrap(apply(sb.repo, sb.env, scoped));
      expect(applied.written).not.toContain(T3_PROJECT_PATH);
      expect(readFileSync(t3Path, "utf-8")).toBe(t3);

      const report = doctor(sb.repo, sb.env, undefined, scoped);
      expect(report.checkErrors).toEqual([]);
      expect(report.drift?.refusals ?? []).toEqual([]);
    } finally {
      sb.cleanup();
    }
  });

  test("a target inside the list is still retired", () => {
    const { sb } = withManagedT3();
    try {
      const checked = check(
        sb.repo,
        sb.env,
        input(BB_SOURCE, [...CLIMB_TARGETS, "t3code"])
      );
      const errors = checked.ok
        ? checked.value.report.refusals
        : checked.errors;
      expect(errors.join("\n")).toContain(T3_PROJECT_PATH);
    } finally {
      sb.cleanup();
    }
  });
});

describe("managed targets keep the history of targets they leave alone", () => {
  test("a later apply of the skipped target still refuses a hand edit", () => {
    const { sb, t3, t3Path } = withManagedT3();
    try {
      unwrap(apply(sb.repo, sb.env, input(BB_SOURCE, ["bb"])));
      const edited = t3.replace(
        "./scripts/bootstrap.sh",
        "./scripts/local-bootstrap.sh"
      );
      expect(edited).not.toBe(t3);
      writeFileSync(t3Path, edited);

      const reapplied = apply(sb.repo, sb.env, input(T3_SOURCE));
      const errors = reapplied.ok
        ? reapplied.value.report.refusals
        : reapplied.errors;
      expect(errors.join("\n")).toContain(T3_PROJECT_PATH);
      expect(readFileSync(t3Path, "utf-8")).toBe(edited);
    } finally {
      sb.cleanup();
    }
  });

  test("a surface an unmanaged target shares is not retired", () => {
    const sb = sandbox(true);
    try {
      const claude = `version = 1\ntargets = ["claude"]\n[share]\ncopy = [".env"]\n`;
      unwrap(apply(sb.repo, sb.env, input(claude)));
      const includePath = nodePath.join(sb.repo, WORKTREEINCLUDE_PATH);
      const include = readFileSync(includePath, "utf-8");

      const applied = unwrap(apply(sb.repo, sb.env, input(BB_SOURCE, ["bb"])));
      expect(applied.report.refusals).toEqual([]);
      expect(applied.written).not.toContain(WORKTREEINCLUDE_PATH);
      expect(readFileSync(includePath, "utf-8")).toBe(include);
    } finally {
      sb.cleanup();
    }
  });
});
