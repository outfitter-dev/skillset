import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "bun:test";
import { buildSkillset, diffSkillsetResult } from "@skillset/core";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { ciSkillset, renderCiReportMarkdown } from "../ci";
import { reconcileManagedPath, renderReconcileReport } from "../reconcile";

const authoringFixture = async (files: Readonly<Record<string, string>> = {}) => {
  const root = await createTestFixtureRoot("skillset-reconcile-rules-");
  await cp(join(process.cwd(), "fixtures/authoring-model"), root, { recursive: true });
  for (const [path, content] of Object.entries(files)) await writeFile(join(root, path), content);
  await buildSkillset(root);
  const read = (path: string) => readFile(join(root, path), "utf8");
  return {
    edit: async (path: string, change: (content: string) => string) => {
      const before = await read(path);
      const after = change(before);
      expect(after).not.toBe(before);
      await writeFile(join(root, path), after);
    },
    read,
    root,
  };
};

const append = (line: string) => (content: string) => `${content}\n${line}\n`;

for (const [label, generatedPath, sourcePath] of [
  ["Claude rule", ".claude/rules/testing.md", ".skillset/rules/testing.md"],
  ["Claude rule with paths", ".claude/rules/docs/writing.md", ".skillset/rules/docs/writing.md"],
  ["Cursor rule", ".cursor/rules/docs/writing.mdc", ".skillset/rules/docs/writing.md"],
  ["Cursor rule in a bracketed directory", ".cursor/rules/app/[slug]/routing.mdc", ".skillset/rules/app/[slug]/routing.md"],
  ["single-rule AGENTS.md", "app/[slug]/AGENTS.md", ".skillset/rules/app/[slug]/routing.md"],
  ["Claude project instructions", ".claude/CLAUDE.md", ".skillset/RULES.md"],
] as const) {
  test(`SET-566: a body edit to a generated ${label} previews and applies one source patch`, async () => {
    const { edit, read, root } = await authoringFixture();
    await edit(generatedPath, append("Added in the generated file."));
    const edited = await read(generatedPath);
    const sourceBefore = await read(sourcePath);

    const preview = await reconcileManagedPath(root, generatedPath);
    const patch = preview.outputResolution.patch ?? "";
    expect(preview.outputResolution.message).toContain("can be moved back");
    expect(preview.sourcePath).toBe(sourcePath);
    expect(patch).toContain(`+++ b/${sourcePath}\n`);
    expect(patch.match(/^[+-](?![+-])/gmu)).toEqual(["+", "+"]);
    expect(renderReconcileReport(preview)).toContain("  proposed source patch:\n    --- a/");
    expect(await read(sourcePath)).toBe(sourceBefore);
    expect(await read(generatedPath)).toBe(edited);

    const applied = await reconcileManagedPath(root, generatedPath, { choice: "output", write: true });
    expect(applied.outputResolution.patch).toBe(patch);
    expect(await read(sourcePath)).toBe(`${sourceBefore.trimEnd()}\n\nAdded in the generated file.\n`);
    expect((await diffSkillsetResult(root)).data).toEqual({ added: [], changed: [], missing: [], removed: [] });
    expect((await read(generatedPath)).trimEnd()).toBe(edited.trimEnd());
  });
}

test("SET-566: the root AGENTS.md front page maps to RULES.md and its sections are refused", async () => {
  const { edit, read, root } = await authoringFixture();
  const generated = await read("AGENTS.md");
  expect(generated).toContain('source=".skillset/rules/testing.md"');
  await edit("AGENTS.md", (content) => content.replace("Keep source ownership explicit.", "Keep source ownership clear."));
  const front = await reconcileManagedPath(root, "AGENTS.md");
  expect(front.outputResolution.patch).toContain("+++ b/.skillset/RULES.md\n");
  expect(front.outputResolution.patch).toContain("-Keep source ownership explicit.\n+Keep source ownership clear.\n");

  for (const change of [
    (content: string) => content.replace("Run focused tests first.", "Run every test."),
    append("After the last section."),
  ]) {
    await writeFile(join(root, "AGENTS.md"), change(generated));
    const refused = await reconcileManagedPath(root, "AGENTS.md");
    expect(refused.outputResolution.status).toBe("refused");
    expect(refused.outputResolution.message).toContain("SET-578");
    expect(refused.outputResolution.patch).toBeUndefined();
  }
});

test("SET-566: an AGENTS.md built from several rules is refused by name, and so is a lone section", async () => {
  const { edit, root } = await authoringFixture();
  await edit("engineering/AGENTS.md", append("Extra."));
  const several = await reconcileManagedPath(root, "engineering/AGENTS.md");
  expect(several.outputResolution.message).toContain("SET-578");
  expect(several.outputResolution.message).not.toContain("Markdown");

  const lone = await authoringFixture();
  await lone.edit("docs/AGENTS.md", (content) => content.replace("Keep documentation concrete.", "Keep it short."));
  const wrapped = await reconcileManagedPath(lone.root, "docs/AGENTS.md");
  expect(wrapped.outputResolution.message).toContain("SET-578");
});

test("SET-566: edits to derived frontmatter name the authored field and write nothing", async () => {
  const { read, root } = await authoringFixture();
  const source = await read(".skillset/rules/docs/writing.md");
  const cursor = await read(".cursor/rules/docs/writing.mdc");
  const claude = await read(".claude/rules/docs/writing.md");
  const cases = [
    [".cursor/rules/docs/writing.mdc", cursor, cursor.replace("docs/*.md", "docs/*.txt"), "paths"],
    [".cursor/rules/docs/writing.mdc", cursor, cursor.replace("alwaysApply: false", "alwaysApply: true"), "paths"],
    [".cursor/rules/docs/writing.mdc", cursor, cursor.replace(/^description: .*$/mu, "description: New."), "description"],
    [".claude/rules/docs/writing.md", claude, claude.replace("docs/*.md", "docs/*.txt"), "paths"],
  ] as const;
  for (const [path, original, edited, key] of cases) {
    expect(edited).not.toBe(original);
    await writeFile(join(root, path), edited);
    const report = await reconcileManagedPath(root, path, { choice: "output" });
    expect(report.outputResolution.status).toBe("refused");
    expect(report.outputResolution.authoredFields).toEqual([{ key, sourcePath: ".skillset/rules/docs/writing.md" }]);
    expect(renderReconcileReport(report)).toContain(`Edit \`${key}:\` in \`.skillset/rules/docs/writing.md\``);
    await expect(reconcileManagedPath(root, path, { choice: "output", write: true })).rejects.toThrow(`\`${key}:\``);
    await writeFile(join(root, path), original);
  }
  expect(await read(".skillset/rules/docs/writing.md")).toBe(source);
});

test("SET-566: rewritten links stay authored, and edits that cannot round-trip are refused", async () => {
  const authored = "# Testing\n\nRead [setup](docs/guides/setup.md).\n\nRun focused tests first.\n";
  const { read, root } = await authoringFixture({ ".skillset/rules/testing.md": authored });
  const path = ".claude/rules/testing.md";
  const generated = await read(path);
  expect(generated).toContain("[setup](../../docs/guides/setup.md)");

  await writeFile(join(root, path), generated.replace("Run focused tests first.", "Run focused tests."));
  const kept = await reconcileManagedPath(root, path, { choice: "output", write: true });
  expect(kept.applied).toBe(true);
  expect(await read(".skillset/rules/testing.md")).toBe(authored.replace("tests first.", "tests."));

  const rebuilt = await read(path);
  for (const [edited, message] of [
    [rebuilt.replace("Read [setup]", "See [setup]"), "a line that Skillset rewrites"],
    [`${rebuilt}\nSee [readme](../../docs/README.md).\n`, "would not give back this edit"],
    [`${rebuilt}\nFrom {{skillset.source_rule}}.\n`, "would not give back this edit"],
  ] as const) {
    await writeFile(join(root, path), edited);
    const refused = await reconcileManagedPath(root, path);
    expect(refused.outputResolution.status).toBe("refused");
    expect(refused.outputResolution.message).toContain(message);
  }
});

test("SET-566: a changed generated header is refused", async () => {
  const { edit, root } = await authoringFixture();
  await edit(".claude/CLAUDE.md", (content) => content.replace("Do not edit directly.", "Edit me."));
  const report = await reconcileManagedPath(root, ".claude/CLAUDE.md");
  expect(report.outputResolution.message).toContain("header line was changed");
});

test("SET-566: the check report carries the patch for edited output only", async () => {
  const { edit, read, root } = await authoringFixture();
  const path = ".claude/rules/testing.md";
  await edit(path, append("Quote ````fences```` safely."));
  const edited = await read(path);
  const report = await ciSkillset(root);
  expect(report.ok).toBe(false);
  const suggestion = report.sourceSuggestions?.find((entry) => entry.generatedPath === path);
  expect(suggestion?.patch).toContain("+++ b/.skillset/rules/testing.md\n");
  expect(renderCiReportMarkdown(report)).toContain("`````diff\n--- a/.skillset/rules/testing.md\n");
  expect(await read(path)).toBe(edited);
});

test("SET-566: the check report does not offer to undo a source edit that is not built yet", async () => {
  const root = await createTestFixtureRoot("skillset-reconcile-stale-");
  await Bun.write(join(root, "skillset.yaml"), "skillset:\n  name: stale\ncompile:\n  targets: [claude]\n");
  await Bun.write(join(root, ".skillset/rules/testing.md"), "# Testing\n\nOld.\n");
  await buildSkillset(root);
  await writeFile(join(root, ".skillset/rules/testing.md"), "# Testing\n\nNew.\n");
  const report = await ciSkillset(root);
  expect(report.drift.changed).toContain(".claude/rules/testing.md");
  expect(JSON.stringify(report.sourceSuggestions ?? [])).not.toContain('"patch"');
});

test("SET-566: Claude project instructions map back to a native root AGENTS.md", async () => {
  const root = await createTestFixtureRoot("skillset-reconcile-native-");
  await Bun.write(
    join(root, "skillset.yaml"),
    "skillset:\n  name: native\nworkspace:\n  nativeAgents: true\ncompile:\n  targets: [claude]\n"
  );
  const authored = "# Root\n\nRead [guide](docs/guide.md).\n\nKeep {{literal}} braces.\n";
  await writeFile(join(root, "AGENTS.md"), authored);
  await buildSkillset(root);
  const path = join(root, ".claude/CLAUDE.md");
  await writeFile(path, `${await readFile(path, "utf8")}\nAdded.\n`);
  const report = await reconcileManagedPath(root, ".claude/CLAUDE.md", { choice: "output", write: true });
  expect(report.outputResolution.patch).toContain("+++ b/AGENTS.md\n");
  expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(`${authored}\nAdded.\n`);
});
