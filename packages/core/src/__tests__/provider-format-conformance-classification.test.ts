import { expect, test } from "bun:test";
import { join } from "node:path";
import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillsetResult } from "../build";
import { checkProviderFormatConformance, formatProviderFormatConformanceReport, providerFormatConformanceFiles } from "../provider-format-conformance";
import type { ProviderFormatConformanceFile } from "../provider-format-conformance";
import type { RenderedFile } from "../types";

const content = new TextEncoder().encode("---\nname: demo\ndescription: Demonstrate classification.\n---\n\nBody.\n");
for (const path of [
  "other/demo/SKILL.md",
  "SKILL.md",
  "plugins/demo/chatgpt/skills/demo/SKILL.md",
  "archive/.claude/skills/demo/SKILL.md",
  "archive/.agents/skills/demo/SKILL.md",
  "plugins/demo/claude/assets/SKILL.md",
  "archive/plugins/demo/cursor/skills/demo/SKILL.md",
]) {
  test(`reports unclassified skill at ${path} without inventing provider evidence`, () => {
    const file: RenderedFile = { path, content, mode: 0o644, sourcePath: ".skillset/skills/demo/SKILL.md" };
    const selected = providerFormatConformanceFiles([file]);
    expect(selected).toHaveLength(1);
    const report = checkProviderFormatConformance(selected);
    expect(report).toMatchObject({ checkedFiles: 1, ok: false, issues: [{ code: "unclassified-skill", outputPath: path, sourcePath: file.sourcePath }] });
    expect(report.issues[0]).not.toHaveProperty("target");
    expect(report.issues[0]).not.toHaveProperty("standardProfile");
    expect(report.issues[0]).not.toHaveProperty("providerRef");
    expect(formatProviderFormatConformanceReport(report)).toContain("supply the skill's resolved provider or standard role");
    expect(formatProviderFormatConformanceReport(report)).not.toContain("undefined");
    expect(checkProviderFormatConformance([...selected, ...selected])).toEqual(report);
  });
}

test("direct role-aware and conventional callers retain classification", () => {
  const files: ProviderFormatConformanceFile[] = [
    { path: "SKILL.md", content, standardProfile: "agent-skills", destination: "skill" },
    { path: "other/demo/SKILL.md", content, target: "codex", destination: "skill" },
    { path: ".claude/skills/demo/SKILL.md", content },
    { content, path: ".skillset/cache/latest/.cursor/skills/demo/SKILL.md" },
    { content, path: ".agents/skills/demo/SKILL.md" },
  ];
  expect(checkProviderFormatConformance(files)).toMatchObject({
    checkedFiles: 5,
    issues: [],
    ok: true,
  });
});

test("only actual project destinations select provider-specific agent and rule validators", () => {
  for (const path of [
    ".claude/agents/review.md",
    ".codex/agents/review.toml",
    ".cursor/agents/review.md",
    ".cursor/rules/nested/review.mdc",
  ]) {
    const file = { content, mode: 0o644, path };
    const mirror = { ...file, path: `.skillset/cache/latest/${path}` };
    const outside = { ...file, path: `archive/${path}` };
    expect(providerFormatConformanceFiles([outside])).toEqual([]);
    expect(providerFormatConformanceFiles([file])).toEqual([file]);
    expect(providerFormatConformanceFiles([mirror])).toEqual([mirror]);
  }
});

test("a shared package uses the declared skill roles even under a provider-like path", () => {
  const path = "bundle/.claude/agents/SKILL.md";
  const file = {
    content: new TextEncoder().encode("---\nname: demo\n---\n\nMissing description.\n"),
    mode: 0o644,
    path,
  };
  const skill = {
    destination: "skill",
    featureId: "plugin-skills",
    outputs: [{ path }],
    schema: "skillset-render-result@2",
    sourceUnit: "plugin.demo.skill:demo",
    status: "rendered",
  } as const;
  const roles = [
    { ...skill, standardProfile: "agent-plugins-1.0" },
    { ...skill, target: "claude" },
    { ...skill, target: "codex" },
  ] as const;
  const selected = providerFormatConformanceFiles([file], roles);
  const report = checkProviderFormatConformance(selected);
  expect(
    report.issues.map((issue) => issue.standardProfile ?? issue.target).toSorted()
  ).toEqual(["agent-plugins-1.0", "claude", "codex"]);
  const reversed = providerFormatConformanceFiles([file], roles.toReversed());
  expect(checkProviderFormatConformance(reversed)).toEqual(report);
});

test("an explicit agent role wins over another provider's conventional path", () => {
  const agent = {
    content: new TextEncoder().encode("name = 'review'\ndescription = 'Reviewer'\ndeveloper_instructions = 'Check the branch.'\n"),
    destination: "agent",
    path: ".claude/agents/review.md",
    target: "codex",
  } as const;
  expect(checkProviderFormatConformance([agent]).issues).toEqual([]);
});

test("validates relocated project-native agents and Cursor rules by resolved source identity", async () => {
  const root = await createTestFixtureRoot("conformance-relocated-native-");
  for (const [path, text] of Object.entries({
    "skillset.yaml": `skillset:
  name: relocated-native
compile:
  targets: [claude, codex, cursor]
claude:
  projectRoot: packages/api/.claude
codex:
  projectRoot: packages/api/.codex
cursor:
  projectRoot: packages/api/.cursor
`,
    ".skillset/_claude/agents/review.md": "---\nname: review\n---\n\nReview.\n",
    ".skillset/_codex/agents/review.toml": "name = 'review'\n",
    ".skillset/_cursor/agents/review.md": "---\nname: review\n---\n\nReview.\n",
    ".skillset/_cursor/rules/review.mdc": "---\nname: review\n---\n\nReview.\n",
  })) await Bun.write(join(root, path), text);

  const build = await buildSkillsetResult(root, { isolated: true });
  expect(build.ok).toBe(true);
  const lookalike = {
    content: new TextEncoder().encode("---\nname: lookalike\n---\n\nUnmanaged.\n"),
    mode: 0o644,
    path: ".skillset/cache/latest/archive/packages/api/.claude/agents/lookalike.md",
  };
  const selected = providerFormatConformanceFiles(
    [...build.data, lookalike],
    build.renderResults
  );
  expect(selected.some((file) => file.path === lookalike.path)).toBe(false);
  expect(
    selected
      .filter((file) => file.featureId === "target-native-islands")
      .map((file) => [file.target, file.destination, file.path])
  ).toEqual([
    ["claude", "agent", ".skillset/cache/latest/packages/api/.claude/agents/review.md"],
    ["codex", "agent", ".skillset/cache/latest/packages/api/.codex/agents/review.toml"],
    ["cursor", "agent", ".skillset/cache/latest/packages/api/.cursor/agents/review.md"],
    ["cursor", "rule", ".skillset/cache/latest/packages/api/.cursor/rules/review.mdc"],
  ]);
  const report = checkProviderFormatConformance(selected);
  expect(report.ok).toBe(false);
  expect([...new Set(report.issues.map((issue) => issue.providerRef))].toSorted()).toEqual([
    "claude-subagent-frontmatter-overlay",
    "codex-subagent-toml-overlay",
    "cursor-agent",
    "cursor-rules",
  ]);
});

test("a missing role is not silently validated with Claude's permissive required fields", () => {
  const file = { path: "unknown/SKILL.md", content: new TextEncoder().encode("No frontmatter.\n") };
  expect(checkProviderFormatConformance([file])).toMatchObject({ ok: false, issues: [{ code: "unclassified-skill" }] });
});

test("does not classify a known plugin support asset as a primary skill", async () => {
  const root = await createTestFixtureRoot("conformance-asset-role-");
  for (const [path, text] of Object.entries({
    "skillset.yaml": "skillset:\n  name: asset-role\n",
    ".skillset/plugins/acme/skillset.yaml": "skillset:\n  name: acme\n",
    ".skillset/plugins/acme/skills/demo/SKILL.md": new TextDecoder().decode(content),
    ".skillset/plugins/acme/assets/SKILL.md": "Asset documentation.\n",
  })) await Bun.write(join(root, path), text);
  const build = await buildSkillsetResult(root, { isolated: true });
  expect(build.ok).toBe(true);
  const selected = providerFormatConformanceFiles(build.data, build.renderResults);
  expect(selected.some((file) => file.path.endsWith("/acme/assets/SKILL.md"))).toBe(false);
  expect(selected.some((file) => file.path.endsWith("/acme/skills/demo/SKILL.md"))).toBe(true);
  expect(checkProviderFormatConformance(selected).ok).toBe(true);
});
