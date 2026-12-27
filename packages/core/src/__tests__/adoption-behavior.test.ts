import { describe, expect, test } from "bun:test";

import type { SkillsetRenderResult } from "../render-result";
import type { ImportNormalization, MigrationFlag } from "@skillset/schema";

import { adoptionBehaviorCounts, adoptionBehaviorLinesFromCounts, renderAdoptionBehavior, summarizeAdoptionBehavior } from "../adoption-behavior";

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
    const lines = summarizeAdoptionBehavior({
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
    expect(renderAdoptionBehavior(lines, "The sections below hold the evidence for each count.")).toEqual([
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
    const counts = adoptionBehaviorCounts(lines);
    expect(counts).toEqual({ lost: 4, normalized: 4, preserved: 5, review: 2, unsupported: 2 });
    expect(renderAdoptionBehavior(adoptionBehaviorLinesFromCounts(counts), "Evidence.").slice(4, -1)).toEqual([
      "- normalized: 4",
      "- preserved: 5",
      "- lost: 4",
      "- unsupported: 2",
      "- needs a decision: 2",
    ]);
  });

  test("lists every behavior even when adoption recorded nothing", () => {
    const rendered = renderAdoptionBehavior(summarizeAdoptionBehavior({ migrationFlags: [], normalizations: [], preservedTokens: 0, renderResults: [render("rendered")] }), "Evidence.");
    expect(rendered.slice(4, -1)).toEqual([
      "- normalized: 0",
      "- preserved: 0",
      "- lost: 0",
      "- unsupported: 0",
      "- needs a decision: 0",
    ]);
  });
});
