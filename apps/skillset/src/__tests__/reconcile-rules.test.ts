import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "bun:test";
import { buildSkillset, diffSkillsetResult } from "@skillset/core";
import { suggestSource } from "@skillset/core/internal/authoring";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { testGitEnv } from "../../../../scripts/test-helpers/git-remote";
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

test("SET-566: the root AGENTS.md front page maps to RULES.md", async () => {
  const { edit, root } = await authoringFixture();
  await edit("AGENTS.md", (content) => content.replace("Keep source ownership explicit.", "Keep source ownership clear."));
  const front = await reconcileManagedPath(root, "AGENTS.md");
  expect(front.outputResolution.patch).toContain("+++ b/.skillset/RULES.md\n");
  expect(front.outputResolution.patch).toContain("-Keep source ownership explicit.\n+Keep source ownership clear.\n");
});

test("SET-578: edits to the front page and a section apply as one patch", async () => {
  const { edit, read, root } = await authoringFixture();
  await edit("AGENTS.md", (content) => content
    .replace("Keep source ownership explicit.", "Keep source ownership clear.")
    .replace("Run focused tests first.", "Run every test."));
  const preview = await reconcileManagedPath(root, "AGENTS.md");
  expect(preview.outputResolution.sourcePaths).toEqual([".skillset/RULES.md", ".skillset/rules/testing.md"]);
  expect(renderReconcileReport(preview)).toContain("  source: .skillset/RULES.md, .skillset/rules/testing.md\n");

  const applied = await reconcileManagedPath(root, "AGENTS.md", { choice: "output", write: true });
  expect(applied.outputResolution.patch).toBe(preview.outputResolution.patch ?? "");
  expect(await read(".skillset/RULES.md")).toContain("Keep source ownership clear.");
  expect(await read(".skillset/rules/testing.md")).toContain("Run every test.");
  expect(await read(".claude/rules/testing.md")).toContain("Run every test.");
  expect((await diffSkillsetResult(root)).data).toEqual({ added: [], changed: [], missing: [], removed: [] });
});

test("SET-578: a failed rebuild takes back every source it wrote", async () => {
  const { edit, read, root } = await authoringFixture();
  const before = [await read(".skillset/RULES.md"), await read(".skillset/rules/testing.md")];
  await edit("AGENTS.md", (content) => content
    .replace("Keep source ownership explicit.", "Keep source ownership clear.")
    .replace("Run focused tests first.", "Run every test."));
  await expect(reconcileManagedPath(root, "AGENTS.md", {
    choice: "output",
    testHooks: { afterSourceWrite: () => { throw new Error("stop here"); } },
    write: true,
  })).rejects.toThrow("stop here");
  expect([await read(".skillset/RULES.md"), await read(".skillset/rules/testing.md")]).toEqual(before);
});

test("SET-578: a rule saved during the rebuild keeps that save, and the other rules are still taken back", async () => {
  const { edit, read, root } = await authoringFixture();
  const frontPage = await read(".skillset/RULES.md");
  const testing = await read(".skillset/rules/testing.md");
  await edit("AGENTS.md", (content) => content
    .replace("Keep source ownership explicit.", "Keep source ownership clear.")
    .replace("Run focused tests first.", "Run every test."));
  for (const [saved, untouched, original] of [
    [".skillset/RULES.md", ".skillset/rules/testing.md", testing],
    [".skillset/rules/testing.md", ".skillset/RULES.md", frontPage],
  ] as const) {
    const current = await read(saved);
    await expect(reconcileManagedPath(root, "AGENTS.md", {
      choice: "output",
      testHooks: { afterSourceWrite: () => edit(saved, () => "Saved by someone else.\n") },
      write: true,
    })).rejects.toThrow(`write preimage changed since planning: ${saved}`);
    expect(await read(saved)).toBe("Saved by someone else.\n");
    expect(await read(untouched)).toBe(original);
    await edit(saved, () => current);
  }
});

test("SET-578: a lone wrapped section leads back to its rule", async () => {
  const { edit, root } = await authoringFixture();
  await edit("docs/AGENTS.md", (content) => content.replace("Keep documentation concrete.", "Keep it short."));
  const report = await reconcileManagedPath(root, "docs/AGENTS.md");
  expect(report.outputResolution.patch).toContain("+++ b/.skillset/rules/docs/writing.md\n");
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

test("SET-566: a body edit that would become source frontmatter is refused", async () => {
  const { read, root } = await authoringFixture();
  const path = ".claude/rules/testing.md";
  const sourcePath = ".skillset/rules/testing.md";
  const source = await read(sourcePath);
  expect(source.startsWith("---")).toBe(false);
  const generated = await read(path);
  const header = generated.slice(0, generated.indexOf("# "));
  for (const block of ['---\npaths: ["src/**"]\n---\n', "\n---\npaths: broken\n"]) {
    await writeFile(join(root, path), `${header}${block}\n${generated.slice(header.length)}`);
    const report = await reconcileManagedPath(root, path);
    expect(report.outputResolution.status).toBe("refused");
    expect(report.outputResolution.patch).toBeUndefined();
    await expect(reconcileManagedPath(root, path, { choice: "output", write: true })).rejects.toThrow("output cannot win");
    expect(await read(sourcePath)).toBe(source);
  }
});

test("SET-566: an edit to output that is behind its source is refused, for instructions and skills", async () => {
  const root = await createTestFixtureRoot("skillset-reconcile-diverged-");
  await Bun.write(join(root, "skillset.yaml"), "skillset:\n  name: diverged\ncompile:\n  targets: [codex]\n");
  const skill = (body: string) => `---\nname: demo\ndescription: Demo skill.\n---\n\n${body}`;
  await Bun.write(join(root, ".skillset/RULES.md"), "# Testing\n\nOld.\n");
  await Bun.write(join(root, ".skillset/skills/demo/SKILL.md"), skill("Old.\n"));
  await buildSkillset(root);
  for (const [generatedPath, sourcePath, next] of [
    ["AGENTS.md", ".skillset/RULES.md", "# Testing\n\nNew.\n"],
    [".agents/skills/demo/SKILL.md", ".skillset/skills/demo/SKILL.md", skill("New.\n")],
  ] as const) {
    const before = await readFile(join(root, generatedPath), "utf8");
    const sourceBefore = await readFile(join(root, sourcePath), "utf8");
    await writeFile(join(root, generatedPath), `${before}\nAdded by hand.\n`);
    await writeFile(join(root, sourcePath), next);
    const report = await reconcileManagedPath(root, generatedPath);
    expect(report.outputResolution.message).toContain("would undo the newer source");
    expect(report.outputResolution.patch).toBeUndefined();
    const suggestion = (await ciSkillset(root)).sourceSuggestions?.find((entry) => entry.generatedPath === generatedPath);
    expect(suggestion?.patch).toBeUndefined();
    await expect(reconcileManagedPath(root, generatedPath, { choice: "output", write: true })).rejects.toThrow("skillset:");
    expect(await readFile(join(root, sourcePath), "utf8")).toBe(next);
    await writeFile(join(root, generatedPath), before);
    await writeFile(join(root, sourcePath), sourceBefore);
  }
});

test("SET-566: printed patches apply with git when they end in a blank context line", async () => {
  const authored = "# Testing\n\nFirst.\n\nSecond.\n\nThird.\n\nLast.\n";
  const { edit, read, root } = await authoringFixture({ ".skillset/rules/testing.md": authored });
  const path = ".claude/rules/testing.md";
  await edit(path, (content) => content.replace("First.", "Changed."));
  const preview = await reconcileManagedPath(root, path);
  expect(preview.outputResolution.patch).toEndWith("\n \n");
  const text = renderReconcileReport(preview).split("\n");
  const start = text.indexOf("  proposed source patch:") + 1;
  const end = text.findIndex((line, index) => index > start && !line.startsWith("    "));
  const printed = `${text.slice(start, end).map((line) => line.slice(4)).join("\n")}\n`;
  const markdown = renderCiReportMarkdown(await ciSkillset(root));
  const fenced = /```diff\n([\s\S]*?\n)```/u.exec(markdown)?.[1] ?? "";
  for (const patch of [printed, fenced]) {
    const applied = Bun.spawnSync(["git", "apply", "-"], { cwd: root, env: testGitEnv(), stdin: Buffer.from(patch) });
    expect(applied.stderr.toString()).toBe("");
    expect(await read(".skillset/rules/testing.md")).toBe(authored.replace("First.", "Changed."));
    await writeFile(join(root, ".skillset/rules/testing.md"), authored);
  }
});

test("SET-566: a one-line edit keeps CRLF line endings in the source", async () => {
  const authored = "# Testing\r\n\r\nFirst.\r\n\r\nLast.\r\n";
  const { edit, read, root } = await authoringFixture({ ".skillset/rules/testing.md": authored });
  await edit(".claude/rules/testing.md", (content) => content.replace("First.", "Changed."));
  const applied = await reconcileManagedPath(root, ".claude/rules/testing.md", { choice: "output", write: true });
  expect(applied.outputResolution.patch?.match(/^[+-](?![+-])/gmu)).toEqual(["-", "+"]);
  expect(await read(".skillset/rules/testing.md")).toBe(authored.replace("First.", "Changed."));
});

test("SET-566: a skill edit leaves authored tokens alone and refuses to change one", async () => {
  const root = await createTestFixtureRoot("skillset-reconcile-skill-token-");
  await Bun.write(join(root, "skillset.yaml"), "skillset:\n  name: token\ncompile:\n  targets: [claude]\n");
  const sourcePath = join(root, ".skillset/skills/demo/SKILL.md");
  const authored = "---\nname: demo\ndescription: Demo skill.\n---\n\nUse {{this.description}}\n\nFirst.\n";
  await Bun.write(sourcePath, authored);
  await buildSkillset(root);
  const path = join(root, ".claude/skills/demo/SKILL.md");
  const generated = await readFile(path, "utf8");
  expect(generated).toContain("Use Demo skill.");
  await writeFile(path, generated.replace("Use Demo skill.", "Try Demo skill."));
  const refused = await reconcileManagedPath(root, ".claude/skills/demo/SKILL.md");
  expect(refused.outputResolution.message).toContain("text that Skillset rewrites");
  await writeFile(path, generated.replace("First.", "Changed."));
  await reconcileManagedPath(root, ".claude/skills/demo/SKILL.md", { choice: "output", write: true });
  expect(await readFile(sourcePath, "utf8")).toBe(authored.replace("First.", "Changed."));
});

const smallFixture = async (files: Readonly<Record<string, string>>, targets = "claude") => {
  const root = await createTestFixtureRoot("skillset-reconcile-small-");
  await Bun.write(join(root, "skillset.yaml"), `skillset:\n  name: small\ncompile:\n  targets: [${targets}]\n  unsupportedDestination: warn\n`);
  for (const [path, content] of Object.entries(files)) await Bun.write(join(root, path), content);
  await buildSkillset(root);
  return {
    output: (path: string, write = false) => reconcileManagedPath(root, path, { choice: "output", write }),
    read: (path: string) => readFile(join(root, path), "utf8"),
    root,
    write: (path: string, content: string) => writeFile(join(root, path), content),
  };
};

test("SET-566: an edit is refused when the lock cannot show whether the source is newer", async () => {
  const { read, root, write } = await smallFixture({ ".skillset/RULES.md": "Old.\n" }, "codex");
  const lock = JSON.parse(await read("skillset.lock"));
  lock.schemaVersion = 4;
  delete lock.headerHash;
  for (const item of lock.items) {
    delete item.provenanceHash;
    delete item.outputHash;
  }
  await write("skillset.lock", JSON.stringify(lock));
  await write(".skillset/RULES.md", "New.\n");
  await write("AGENTS.md", append("Added.")(await read("AGENTS.md")));
  const report = await suggestSource(root, "AGENTS.md", { write: true });
  expect(report).toMatchObject({ status: "refused" });
  expect(report.message).toContain("does not show whether the source has changed");
  expect(await read(".skillset/RULES.md")).toBe("New.\n");
});

test("SET-566: literal frontmatter in a native AGENTS.md stays in the source", async () => {
  const authored = "---\npaths: [src/**]\n---\n\nFirst.\n\nLast.\n";
  const { output, read, root, write } = await smallFixture({
    "AGENTS.md": authored,
    "skillset.yaml": "skillset:\n  name: small\nworkspace:\n  nativeAgents: true\ncompile:\n  targets: [claude]\n",
  });
  await write(".claude/CLAUDE.md", (await read(".claude/CLAUDE.md")).replace("Last.", "Changed."));
  await output(".claude/CLAUDE.md", true);
  expect(await read("AGENTS.md")).toBe(authored.replace("Last.", "Changed."));
  expect((await diffSkillsetResult(root)).data.changed).toEqual([]);
});

test("SET-566: an empty rule accepts its first text from the generated file", async () => {
  const { output, read, root, write } = await smallFixture({
    ".skillset/rules/later.md": "---\ndescription: To write.\npaths: [\"src/**\"]\n---\n",
  });
  const path = ".claude/rules/later.md";
  await write(path, append("Now written.")(await read(path)));
  await output(path, true);
  expect(await read(".skillset/rules/later.md")).toEndWith("---\n\nNow written.\n");
  expect((await diffSkillsetResult(root)).data.changed).toEqual([]);
});

test("SET-566: text around a token that renders to several lines can still move back", async () => {
  const source = (body: string) =>
    `---\nname: demo\ndescription: Demo.\nmetadata:\n  config:\n    first: 1\n    second: 2\n---\n\n${body}\n`;
  const body = "Before.\n\n{{this.metadata.config}}\n\nAfter.";
  const { output, read, root, write } = await smallFixture({ ".skillset/skills/demo/SKILL.md": source(body) });
  const path = ".claude/skills/demo/SKILL.md";
  const generated = await read(path);
  expect(generated).toContain('"second": 2');

  await write(path, generated.replace('"second": 2', '"second": 3'));
  expect((await output(path)).outputResolution.message).toContain("rewrites when it renders this skill");

  await write(path, generated.replace("Before.", "Before the config.").replace("After.", "After the config.\n\nThe end."));
  await output(path, true);
  expect(await read(".skillset/skills/demo/SKILL.md")).toBe(
    source("Before the config.\n\n{{this.metadata.config}}\n\nAfter the config.\n\nThe end.")
  );
  expect((await diffSkillsetResult(root)).data.changed).toEqual([]);
});

test("SET-566: a skill edit that the next build would undo is refused", async () => {
  const { output, read, write } = await smallFixture({
    ".skillset/skills/demo/SKILL.md":
      "---\nname: demo\ndescription: Demo.\nmetadata:\n  config: {}\n---\n\n```json\n{{this.metadata.config}}\n```\n",
  });
  const path = ".claude/skills/demo/SKILL.md";
  const generated = await read(path);
  await write(path, generated.replace("```json\n{}\n```", "{}"));
  expect(await read(path)).not.toBe(generated);
  expect((await output(path)).outputResolution.message).toContain("would not give back this edit");
});
