import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { suggestSource } from "../authoring";
import { buildSkillset } from "../build";
import { parseInstructionSections } from "../instruction-sections";

const GENERATED = "engineering/AGENTS.md";
const CODING = ".skillset/rules/engineering/coding-guidance.md";
const TYPESCRIPT = ".skillset/rules/engineering/typescript.md";

const twoRuleFile = async () => {
  const root = await createTestFixtureRoot("skillset-instruction-sections-");
  await cp(join(process.cwd(), "fixtures/authoring-model"), root, { recursive: true });
  await writeFile(join(root, CODING), "# Coding\n\nPrefer small modules.\n");
  await writeFile(join(root, TYPESCRIPT), "---\npaths:\n  - \"*.ts\"\n---\n\n# TypeScript\n\nAvoid casts.\n");
  await buildSkillset(root);
  const generated = await readFile(join(root, GENERATED), "utf8");
  return {
    generated,
    root,
    suggest: async (edited: string, write = false) => {
      expect(edited).not.toBe(generated);
      await writeFile(join(root, GENERATED), edited);
      const report = await suggestSource(root, GENERATED, { write });
      expect(await readFile(join(root, GENERATED), "utf8")).toBe(edited);
      return report;
    },
  };
};

const patchedFiles = (patch: string | undefined): readonly string[] =>
  [...(patch ?? "").matchAll(/^\+\+\+ b\/(.*)$/gmu)].map(([, path]) => path ?? "");

describe("parseInstructionSections", () => {
  test("splits rendered output into its front page and sections", async () => {
    const { generated, root } = await twoRuleFile();
    const nested = parseInstructionSections(generated);
    expect(nested.sections.map(({ appliesTo, source, tagName }) => ({ appliesTo, source, tagName }))).toEqual([
      { appliesTo: "engineering/**", source: CODING, tagName: "coding_guidance" },
      { appliesTo: "engineering/*.ts", source: TYPESCRIPT, tagName: "typescript" },
    ]);
    expect(nested.sections[0]?.body).toBe("# Coding\n\nPrefer small modules.");
    expect(nested.trailing).toBe("");

    const front = parseInstructionSections(await readFile(join(root, "AGENTS.md"), "utf8"));
    expect(front.frontPage).toContain("Keep source ownership explicit.");
    expect(front.sections.map((section) => section.source)).toEqual([".skillset/rules/testing.md"]);
  });

  test("reads escaped attributes, repeated tag names and CRLF", () => {
    const section = (source: string, body: string) =>
      `<rule\n  source="${source}"\n  applies_to="**" >\n\n${body}\n\n</rule>`;
    const text = `${section("a &amp;lt; b.md", "One.")}\n\n${section("&quot;c&quot;.md", "Two.")}\n`;
    expect(parseInstructionSections(text.replaceAll("\n", "\r\n")).sections.map(({ body, source }) => [source, body]))
      .toEqual([["a &lt; b.md", "One."], ['"c".md', "Two."]]);
  });

  test("leaves edited, unclosed and example tags in the surrounding text", () => {
    const tag = '<rule\n  source="a.md"\n  applies_to="**" >\n\nBody.\n\n</rule>\n';
    for (const text of [tag.replace("<rule", "<rule extra"), tag.replace("</rule>", ""), tag.replace("  source", "source")]) {
      expect(parseInstructionSections(text)).toEqual({ frontPage: text, sections: [], trailing: "" });
    }
    expect(parseInstructionSections(tag, (source) => source !== "a.md").sections).toEqual([]);
    for (const fence of ["```", "~~~~"]) {
      const text = `Example:\n\n${fence}md\n${tag}${fence}\n\n${tag}`;
      const parsed = parseInstructionSections(text);
      expect(parsed.sections.map(({ body }) => body)).toEqual(["Body."]);
      expect(parsed.frontPage).toContain(`${fence}md`);
    }
    expect(parseInstructionSections(`\`\`\`\n${tag}`).sections).toHaveLength(1);
  });
});

describe("edits to a two-rule AGENTS.md", () => {
  test("each section leads back to its own rule, and several make one patch", async () => {
    const { generated, root, suggest } = await twoRuleFile();
    const coding = generated.replace("Prefer small modules.", "Prefer tiny modules.");
    const typescript = generated.replace("Avoid casts.", "Avoid casts.\n\nExplain why.");
    expect(patchedFiles((await suggest(coding)).patch)).toEqual([CODING]);
    expect(patchedFiles((await suggest(typescript)).patch)).toEqual([TYPESCRIPT]);

    const both = coding.replace("Avoid casts.", "Avoid casts.\n\nExplain why.");
    const preview = await suggest(both);
    expect(patchedFiles(preview.patch)).toEqual([CODING, TYPESCRIPT]);
    expect(preview.sourcePaths).toEqual([CODING, TYPESCRIPT]);
    const applied = await suggest(both, true);
    expect(applied.patch).toBe(preview.patch ?? "");
    expect(await readFile(join(root, CODING), "utf8")).toBe("# Coding\n\nPrefer tiny modules.\n");
    expect(await readFile(join(root, TYPESCRIPT), "utf8")).toBe(
      "---\npaths:\n  - \"*.ts\"\n---\n\n# TypeScript\n\nAvoid casts.\n\nExplain why.\n"
    );
  });

  test("an edit is refused when another rule in the file has newer source", async () => {
    const { generated, root, suggest } = await twoRuleFile();
    const newer = "# Coding\n\nPrefer pure modules.\n";
    await writeFile(join(root, CODING), newer);
    const report = await suggest(generated.replace("Avoid casts.", "Avoid any."), true);
    expect(report.message).toContain("would undo the newer source");
    expect(report.patch).toBeUndefined();
    expect(await readFile(join(root, CODING), "utf8")).toBe(newer);
  });

  test("a section body that would read as frontmatter is refused", async () => {
    const { generated, root, suggest } = await twoRuleFile();
    const before = await readFile(join(root, CODING), "utf8");
    const report = await suggest(generated.replace("# Coding", '---\npaths: ["src/**"]\n---\n\n# Coding'), true);
    expect(report.message).toContain("read as frontmatter");
    expect(await readFile(join(root, CODING), "utf8")).toBe(before);
  });

  test("a changed tag is refused with the authored field and rule", async () => {
    const { generated, root, suggest } = await twoRuleFile();
    const source = await readFile(join(root, TYPESCRIPT), "utf8");
    for (const edited of [
      generated.replace('applies_to="engineering/*.ts"', 'applies_to="**"'),
      generated.replaceAll("typescript>", "reviews>").replace("<typescript", "<reviews"),
      generated.replace("</typescript>\n", ""),
    ]) {
      const report = await suggest(edited, true);
      expect(report.status).toBe("refused");
      expect(report.patch).toBeUndefined();
      expect(report.message).toContain(`Edit \`paths:\` in \`${TYPESCRIPT}\``);
      expect(report.authoredFields).toEqual([{ key: "paths", sourcePath: TYPESCRIPT }]);
    }
    expect(await readFile(join(root, TYPESCRIPT), "utf8")).toBe(source);
  });

  test("text that no section owns is refused with the sections beside it", async () => {
    const { generated, suggest } = await twoRuleFile();
    const between = await suggest(generated.replace("</coding_guidance>\n", "</coding_guidance>\n\nStray.\n"));
    expect(between.message).toContain(`between the sections for \`${CODING}\` and \`${TYPESCRIPT}\``);
    expect(between.patch).toBeUndefined();
    expect((await suggest(`${generated}\nStray.\n`)).message).toContain(`next to the one for \`${TYPESCRIPT}\``);
    expect((await suggest(generated.replace("<coding_guidance", "Stray.\n\n<coding_guidance"))).message)
      .toContain(`next to the one for \`${CODING}\``);
  });

  test("an edit that would end a section early or repeat one is refused", async () => {
    const { generated, suggest } = await twoRuleFile();
    const early = await suggest(generated.replace("Prefer small modules.", "Prefer small modules.\n\n</coding_guidance>\n\nMore."));
    expect(early.status).toBe("refused");
    const section = generated.slice(generated.indexOf("<typescript"));
    expect((await suggest(`${generated}\n${section}`)).message).toContain("adds a second section");
  });
});
