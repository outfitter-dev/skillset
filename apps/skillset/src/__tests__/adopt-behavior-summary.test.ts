import { describe, expect, test } from "bun:test";

import type { SkillsetRenderResult } from "@skillset/core";
import type { ImportNormalization, MigrationFlag } from "@skillset/schema";

import { renderAdoptBehaviorSummary, summarizeAdoptBehavior } from "../adopt-behavior-summary";

const baseFlag: MigrationFlag = {
  code: "ambiguous-document-reference",
  disposition: "ambiguous",
  evidence: [{ summary: "Literal filename has no explicit role declaration." }],
  fingerprints: { content: `sha256:${"a".repeat(64)}`, context: `sha256:${"b".repeat(64)}` },
  history: [],
  id: "adopt-0123456789abcdef01234567",
  message: "Review whether this names a literal file.",
  placement: { kind: "sidecar", reason: "fixture" },
  relatedReportIds: [],
  severity: "error",
  source: { path: ".skillset/skills/demo/SKILL.md" },
  state: "open",
};

const normalization: ImportNormalization = {
  code: "manifest.name",
  destination: { path: ".skillset/plugins/demo/plugin.yaml", pointer: "" },
  dialect: "claude",
  evidence: ["fixture"],
  fidelity: "unknown",
  occurrences: 1,
  source: { path: ".claude-plugin/plugin.json", pointer: "" },
};

function flag(disposition: MigrationFlag["disposition"]): MigrationFlag {
  return { ...baseFlag, disposition };
}

function render(status: SkillsetRenderResult["status"]): SkillsetRenderResult {
  return { featureId: "skill", schema: "skillset-render-result@2", sourceUnit: "skill:demo", status, target: "codex" };
}

describe("adoption behavior summary", () => {
  test("sorts every record kind under one behavior each", () => {
    const lines = summarizeAdoptBehavior({
      migrationFlags: [flag("ambiguous"), flag("ambiguous"), flag("provider-native"), flag("lossy-unsupported"), flag("omitted-dependency-scope"), flag("proven-normalization")],
      normalizations: [normalization, normalization],
      preservedTokens: 3,
      renderResults: [render("rendered"), render("transformed"), render("target_native"), render("lossy"), render("degraded"), render("unsupported"), render("unsupported"), render("intentionally_skipped")],
    });
    expect(lines.map((line) => [line.behavior, line.total])).toEqual([
      ["normalized", 4],
      ["preserved", 5],
      ["lost", 4],
      ["unsupported", 2],
      ["review", 2],
    ]);
    expect(renderAdoptBehaviorSummary(lines)).toEqual([
      "## Behavior",
      "",
      "What adoption did with the source, by behavior. The sections below hold the evidence for each count.",
      "",
      "- normalized: 4 (2 import normalizations, 1 proven-normalization finding, 1 transformed render result)",
      "- preserved: 5 (1 provider-native finding, 1 target_native render result, 3 verbatim recognized tokens)",
      "- lost: 4 (1 degraded render result, 1 lossy render result, 1 lossy-unsupported finding, 1 omitted-dependency-scope finding)",
      "- unsupported: 2 (2 unsupported render results)",
      "- needs a decision: 2 (2 ambiguous findings)",
      "",
    ]);
  });

  test("lists every behavior even when adoption recorded nothing", () => {
    const rendered = renderAdoptBehaviorSummary(summarizeAdoptBehavior({ migrationFlags: [], normalizations: [], preservedTokens: 0, renderResults: [render("rendered")] }));
    expect(rendered.slice(4, -1)).toEqual([
      "- normalized: 0",
      "- preserved: 0",
      "- lost: 0",
      "- unsupported: 0",
      "- needs a decision: 0",
    ]);
  });
});
