import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { buildSkillsetResult, SkillsetRenderResultError, type SkillsetRenderResult } from "@skillset/core";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { normalizeSkillsetFixtureFiles } from "../../../../scripts/test-helpers/skillset-config";

const SKILL = `
---
description: Help with repository tasks.
---

Help with the task.
`;

async function fixture(targets: string, plugin: string, policy = "warn"): Promise<string> {
  const root = await createTestFixtureRoot("skillset-listing-loss-");
  const files = normalizeSkillsetFixtureFiles({
    "skillset.yaml": `
skillset:
  name: listing-loss
compile:
  targets: [${targets}]
  unsupportedDestination: ${policy}
`,
    ".skillset/plugins/tools/skillset.yaml": plugin,
    ".skillset/plugins/tools/skills/helper/SKILL.md": SKILL,
    ".skillset/plugins/tools/assets/one.png": "one",
    ".skillset/plugins/tools/assets/dark.png": "dark",
    ".skillset/plugins/tools/assets/other.png": "other",
  });
  for (const [path, content] of Object.entries(files)) {
    await Bun.write(join(root, path), `${content.trim()}\n`);
  }
  return root;
}

function listingDiagnostics(results: readonly SkillsetRenderResult[], target: string) {
  return results
    .filter(
      (outcome) =>
        outcome.sourceUnit === "plugin.tools.config:root" &&
        outcome.featureId === "plugin-manifests" &&
        outcome.target === target
    )
    .flatMap((outcome) => (outcome.diagnostics ?? []).map((diagnostic) => ({ ...diagnostic, status: outcome.status })));
}

describe("listing fields no enabled target carries", () => {
  it("are lossy on a Claude-only plugin manifest, pointing at the authored key", async () => {
    const root = await fixture(
      "claude",
      `
skillset:
  name: tools
  homepage: https://example.com/tools
  listing:
    summary: Short tools summary.
    description: The long tools description.
    screenshots: [./assets/one.png]
  presentation:
    brandColor: "#112233"
`
    );
    const build = await buildSkillsetResult(root);
    const diagnostics = listingDiagnostics(build.renderResults, "claude");
    expect(diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.path, diagnostic.status])).toEqual([
      ["render/claude-listing-field-omitted", ".skillset/plugins/tools: $.skillset.listing.description", "lossy"],
      ["render/claude-listing-field-omitted", ".skillset/plugins/tools: $.skillset.listing.screenshots", "lossy"],
      ["render/claude-listing-field-omitted", ".skillset/plugins/tools: $.skillset.presentation.brandColor", "lossy"],
    ]);
    expect(diagnostics[0]?.message).toContain("no enabled target renders this value");
  });

  it("block the build under the default error policy", async () => {
    const root = await fixture(
      "claude",
      `
skillset:
  name: tools
  listing:
    screenshots: [./assets/one.png]
`,
      "error"
    );
    await expect(buildSkillsetResult(root)).rejects.toThrow(SkillsetRenderResultError);
  });

  it("are not reported while another enabled target still carries the value", async () => {
    const root = await fixture(
      "claude, codex",
      `
skillset:
  name: tools
  listing:
    summary: Short tools summary.
    description: The long tools description.
    screenshots: [./assets/one.png]
    category: Developer Tools
`
    );
    const build = await buildSkillsetResult(root);
    expect(listingDiagnostics(build.renderResults, "claude")).toEqual([]);
    expect(listingDiagnostics(build.renderResults, "codex")).toEqual([]);
  });

  it("are reported when a provider override replaces the only carrying destination", async () => {
    const root = await fixture(
      "codex",
      `
skillset:
  name: tools
  listing:
    logo_dark: ./assets/dark.png
codex:
  manifest:
    interface:
      logoDark: ./assets/other.png
`
    );
    const build = await buildSkillsetResult(root);
    expect(listingDiagnostics(build.renderResults, "codex").map((diagnostic) => diagnostic.path)).toEqual([
      ".skillset/plugins/tools: $.skillset.listing.logo_dark",
    ]);
  });

  it("leave the dedicated Cursor category evidence as the only report for that field", async () => {
    const root = await fixture(
      "cursor",
      `
skillset:
  name: tools
  listing:
    category: Developer Tools
`
    );
    const build = await buildSkillsetResult(root);
    expect(listingDiagnostics(build.renderResults, "cursor").map((diagnostic) => diagnostic.code)).toEqual([
      "render/cursor-listing-category-omitted",
    ]);
  });

  it("compare authored strings as renderers read them, so a folded summary is carried", async () => {
    const root = await fixture(
      "claude",
      `
skillset:
  name: tools
  listing:
    summary: >
      Review code.
`,
      "error"
    );
    const build = await buildSkillsetResult(root);
    expect(listingDiagnostics(build.renderResults, "claude")).toEqual([]);
  });

  it("count the Agent Plugins root manifest as a carrier when a provider override replaces the value", async () => {
    const root = await fixture(
      "claude",
      `
skillset:
  name: tools
  listing:
    summary: Workflow tools
claude:
  manifest:
    description: Claude workflow tools
`,
      "error"
    );
    const build = await buildSkillsetResult(root);
    expect(listingDiagnostics(build.renderResults, "claude")).toEqual([]);
  });

  it("are reported on the Agent Plugins manifest when no provider target is enabled", async () => {
    const plugin = `
skillset:
  name: tools
  listing:
    keywords: [review]
    screenshots: [./assets/one.png]
`;
    const results = (await buildSkillsetResult(await fixture("", plugin))).renderResults
      .filter((outcome) => outcome.sourceUnit === "plugin.tools.config:root" && outcome.target === undefined)
      .flatMap((outcome) => (outcome.diagnostics ?? []).map((diagnostic) => [diagnostic.code, diagnostic.path, outcome.status]));
    expect(results).toEqual([
      ["render/agent-plugins-listing-field-omitted", ".skillset/plugins/tools: $.skillset.listing.screenshots", "lossy"],
    ]);
    await expect(buildSkillsetResult(await fixture("", plugin, "error"))).rejects.toBeInstanceOf(SkillsetRenderResultError);
  });

  it("treat whitespace-padded listing strings and top-level homepage as carried when rendered trimmed", async () => {
    const codexRoot = await fixture(
      "codex",
      `
skillset:
  name: tools
  listing:
    category: " Developer Tools "
    summary: " Short tools summary. "
    display_name: " Tools Plugin "
`,
      "error"
    );
    const codexBuild = await buildSkillsetResult(codexRoot);
    expect(listingDiagnostics(codexBuild.renderResults, "codex")).toEqual([]);

    const claudeRoot = await fixture(
      "claude",
      `
skillset:
  name: tools
  homepage: " https://example.com/tools "
  listing:
    summary: " Short tools summary. "
`,
      "error"
    );
    const claudeBuild = await buildSkillsetResult(claudeRoot);
    expect(listingDiagnostics(claudeBuild.renderResults, "claude")).toEqual([]);
  });

  it("point omission diagnostics at the key readSourceListing actually read", async () => {
    const root = await fixture(
      "claude",
      `
skillset:
  name: tools
  summary: Top-level summary.
  keywords: [alpha]
  category: Top-level category
  presentation:
    summary: ""
    color: "   "
    brandColor: "#112233"
    keywords: [ignored]
claude:
  manifest:
    description: Overridden description.
    keywords: [beta]
  marketplace:
    category: Overridden category
`
    );
    const build = await buildSkillsetResult(root);
    // The Agent Plugins root manifest still carries the top-level summary and keywords, and the
    // marketplace override replaces the category, so only fields nothing carries are reported,
    // each at the key the reader used.
    expect(listingDiagnostics(build.renderResults, "claude").map((diagnostic) => diagnostic.path).toSorted()).toEqual([
      ".skillset/plugins/tools: $.skillset.category",
      ".skillset/plugins/tools: $.skillset.presentation.brandColor",
    ]);
  });

  it("count the emitted Claude marketplace entry as a carrier", async () => {
    const root = await fixture(
      "claude",
      `
skillset:
  name: tools
  listing:
    summary: Short tools summary.
    category: Developer Tools
`,
      "error"
    );
    const build = await buildSkillsetResult(root);
    expect(listingDiagnostics(build.renderResults, "claude")).toEqual([]);
  });
});
