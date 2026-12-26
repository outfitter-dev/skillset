import { describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { buildSkillset, buildSkillsetResult, diffSkillset, verifySkillset } from "../build";
import { listGeneratedEntries } from "../authoring";

const SKILL = "---\nname: s\ndescription: Use s.\n---\n\nBody.\n";
const VALID_LOCK = `${JSON.stringify({ items: [], outputRoot: ".", schemaVersion: 5, target: "workspace" })}\n`;

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("lock-named-source-");
  const all = { "skillset.yaml": "compile:\n  targets: [claude, codex, cursor]\n", ...files };
  for (const [path, content] of Object.entries(all)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const read = (root: string, path: string) => readFile(join(root, path), "utf8");

describe("a lock that source ships as an example", () => {
  test.each([
    ["an unsupported version", JSON.stringify({ schemaVersion: 99 })],
    ["invalid JSON", "<<<<<<< ours\n{\n"],
    ["a valid lock", VALID_LOCK],
  ])("%s is copied byte for byte, and later edits are ordinary source changes", async (_label, example) => {
    const root = await workspace({
      ".skillset/plugins/p/skills/q/SKILL.md": SKILL.replace("name: s", "name: q"),
      ".skillset/plugins/p/skills/q/examples/skillset.lock": example,
      ".skillset/plugins/p/skillset.yaml": "skillset:\n  name: p\n  description: Use p.\n",
      ".skillset/skills/s/SKILL.md": SKILL,
      ".skillset/skills/s/examples/skillset.lock": example,
      ".skillset/skills/s/skillset.lock": example,
    });
    const outputs = [
      ".agents/skills/s/examples/skillset.lock",
      ".agents/skills/s/skillset.lock",
      ".claude/skills/s/examples/skillset.lock",
      "plugins/p/skills/q/examples/skillset.lock",
    ];
    await buildSkillset(root);
    for (const output of outputs) expect(await read(root, output)).toBe(example);
    await verifySkillset(root);
    expect((await listGeneratedEntries(root)).map(({ outputPath }) => outputPath)).toContain(".claude/skills/s/SKILL.md");

    await writeFile(join(root, ".skillset/skills/s/examples/skillset.lock"), "changed\n");
    await buildSkillset(root);
    expect(await read(root, outputs[0] ?? "")).toBe("changed\n");

    await rm(join(root, ".skillset/skills/s/examples"), { recursive: true });
    expect((await diffSkillset(root)).removed).toContain(outputs[0] ?? "");
    await buildSkillset(root);
    expect(read(root, outputs[0] ?? "")).rejects.toThrow("ENOENT");
    await verifySkillset(root);
  });

  test("an edit to the copy is a managed edit, and repair can restore that one file", async () => {
    const root = await workspace({
      ".skillset/skills/s/SKILL.md": SKILL,
      ".skillset/skills/s/examples/skillset.lock": VALID_LOCK,
    });
    const copy = ".claude/skills/s/examples/skillset.lock";
    await buildSkillset(root);
    await writeFile(join(root, copy), "edited\n");
    await expect(verifySkillset(root)).rejects.toThrow();
    const result = await buildSkillsetResult(root, { repair: { discardEdits: true, paths: [copy] } });
    expect(result.diagnostics.map(({ code }) => code)).not.toContain("repair-path-unmanaged");
    expect(await read(root, copy)).toBe(VALID_LOCK);
  });

  test("a damaged lock at a managed root still stops the build", async () => {
    const root = await workspace({
      ".skillset/skills/s/SKILL.md": SKILL,
      ".skillset/skills/s/examples/skillset.lock": VALID_LOCK,
    });
    await buildSkillset(root);
    await writeFile(join(root, ".claude/skills/skillset.lock"), JSON.stringify({ schemaVersion: 99 }));
    await expect(buildSkillset(root)).rejects.toThrow(".claude/skills/skillset.lock");
    await expect(verifySkillset(root)).rejects.toThrow();
  });
});

describe.skipIf(process.platform === "win32")("a source name with a backslash", () => {
  test.each([
    ["a rule", ".skillset/rules/a\\b.md", "# Rule\n"],
    ["a skill's companion", ".skillset/skills/s/references/a\\b.txt", "text\n"],
    ["a plugin's file", ".skillset/plugins/p/skills/q/scripts/a\\b.sh", "echo\n"],
  ])("%s is refused by name", async (_label, path, content) => {
    const root = await workspace({
      ".skillset/plugins/p/skills/q/SKILL.md": SKILL.replace("name: s", "name: q"),
      ".skillset/plugins/p/skillset.yaml": "skillset:\n  name: p\n  description: Use p.\n",
      ".skillset/skills/s/SKILL.md": SKILL,
      [path]: content,
    });
    await expect(buildSkillset(root)).rejects.toThrow(/a\\b\.\w+ has a backslash in its name/u);
    await expect(read(root, "skillset.lock")).rejects.toThrow("ENOENT");
  });
});
