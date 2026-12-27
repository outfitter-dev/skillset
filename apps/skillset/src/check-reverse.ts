import type { SkillsetDiff } from "@skillset/core";
import type { SourceSuggestionReport } from "@skillset/core/internal/authoring";
import { quoteShellArgument } from "@skillset/core/internal/shell-argument";
import type { SkillsetOptions } from "@skillset/core/internal/types";

import { ciSkillset, fencedBlock, hasDrift } from "./ci";

export interface ReverseCheckReport {
  readonly buildError?: string;
  readonly drift: SkillsetDiff;
  readonly mode: "reverse";
  /** True when no generated file differs from its source. */
  readonly ok: boolean;
  readonly sourceSuggestions: readonly SourceSuggestionReport[];
}

/**
 * Report which authored files the edits in generated output belong in.
 *
 * It asks the ordinary check for its drift and source patches, never lets it
 * write, and leaves lint and change entries to `check --ci`.
 */
export async function reverseCheck(
  rootPath: string,
  options: SkillsetOptions
): Promise<ReverseCheckReport> {
  const report = await ciSkillset(rootPath, options);
  return {
    ...(report.buildError === undefined ? {} : { buildError: report.buildError }),
    drift: report.drift,
    mode: "reverse",
    ok: report.buildError === undefined && !hasDrift(report.drift),
    sourceSuggestions: report.sourceSuggestions ?? [],
  };
}

export function renderReverseReportMarkdown(report: ReverseCheckReport): string {
  const lines = ["## Edits to move back to source", ""];
  if (report.ok) lines.push("Generated output matches its source.");
  if (report.buildError !== undefined) lines.push("The source does not build, so no edit could be traced:", "", fencedBlock(report.buildError, ""));
  for (const { detail, patch, path } of describe(report)) {
    lines.push(`- \`${path}\`: ${detail}`);
    if (patch !== undefined) lines.push("", fencedBlock(patch, "diff"), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function printReverseReport(report: ReverseCheckReport): void {
  for (const { detail, patch, path } of describe(report)) {
    console.log(`  ${path}: ${detail}`);
    if (patch !== undefined) {
      for (const line of patch.replace(/\n$/u, "").split("\n")) console.log(`    ${line}`);
    }
  }
  if (report.buildError !== undefined) console.log(`  build error: ${report.buildError}`);
  console.log(report.ok
    ? "skillset: generated output matches its source"
    : "skillset: generated output differs from its source; nothing was written");
}

function describe(report: ReverseCheckReport): readonly {
  readonly detail: string;
  readonly patch?: string;
  readonly path: string;
}[] {
  const { added, changed, missing, removed } = report.drift;
  const suggestions = new Map(report.sourceSuggestions.map((entry) => [entry.generatedPath, entry]));
  return [...new Set([...added, ...changed, ...missing, ...removed])].map((path) => {
    const suggestion = suggestions.get(path);
    if (suggestion?.patch !== undefined) {
      const files = suggestion.sourcePaths ?? [suggestion.sourcePath ?? "its source"];
      return {
        detail: `apply this patch to ${files.map((file) => `\`${file}\``).join(" and ")}, or run \`skillset reconcile ${quoteShellArgument(path)} --use output --yes\`.`,
        patch: suggestion.patch,
        path,
      };
    }
    if (suggestion?.status === "refused") return { detail: suggestion.message, path };
    return { detail: "no edit to move back; `skillset build --yes` refreshes it from source.", path };
  });
}
