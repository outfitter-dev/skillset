import { expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { createTestFixtureRoot } from "../../test-helpers/fixture-root";
import { classifyContent, classifyDifferences, countDifferenceClasses } from "../external-differences";

const bytes = (text: string) => new TextEncoder().encode(text);

test("line endings, trailing spaces and the final newline are formatting", () => {
  expect(classifyContent("hooks/run.sh", bytes("echo hi  \r\nexit 0\r\n"), bytes("echo hi\nexit 0"))).toBe("formatting");
});

test("JSON with the same value in another key order is formatting", () => {
  expect(classifyContent("plugin.json", bytes('{"name":"a","version":"1"}'), bytes('{\n  "version": "1",\n  "name": "a"\n}\n'))).toBe("formatting");
  expect(classifyContent("plugin.json", bytes('{"name":"a"}'), bytes('{"name":"b"}'))).toBe("content");
});

test("a changed value under an own __proto__ key is content", () => {
  const before = bytes('{"__proto__":{"command":"before"}}');
  expect(classifyContent("hooks.json", before, bytes('{"__proto__":{"command":"after"}}'))).toBe("content");
  expect(classifyContent("hooks.json", before, bytes('{ "__proto__": { "command": "before" } }\n'))).toBe("formatting");
});

test("a Markdown file whose body is unchanged is frontmatter-only", () => {
  const original = "---\nname: demo\nallowed-tools: Read\n---\n\nBody line.\n";
  const generated = "---\nname: demo\ndescription: Demo.\n---\nBody line.\n";
  expect(classifyContent("skills/demo/SKILL.md", bytes(original), bytes(generated))).toBe("frontmatter-only");
});

test("an empty frontmatter block rewritten as {} is frontmatter-only", () => {
  expect(classifyContent("commands/x.md", bytes("---\n---\n\nDo x.\n"), bytes("---\n{}\n---\n\nDo x.\n"))).toBe("frontmatter-only");
});

test("a changed Markdown body is content, even when frontmatter also changed", () => {
  const original = "---\nname: demo\n---\nFollow @alice.\n";
  const generated = "---\nname: demo\ndescription: x\n---\nFollow $alice.\n";
  expect(classifyContent("skills/demo/SKILL.md", bytes(original), bytes(generated))).toBe("content");
});

test("frontmatter-only applies to Markdown alone", () => {
  expect(classifyContent("notes.txt", bytes("---\na: 1\n---\nsame\n"), bytes("---\na: 2\n---\nsame\n"))).toBe("content");
});

test("invalid UTF-8 is content, and identical bytes are mode-only", () => {
  expect(classifyContent("blob.bin", new Uint8Array([0xff, 0x00]), new Uint8Array([0xfe, 0x00]))).toBe("content");
  expect(classifyContent("run.sh", bytes("x\n"), bytes("x\n"))).toBe("mode-only");
});

test("classifyDifferences reads both trees and keeps input order", async () => {
  const root = await createTestFixtureRoot("external-differences");
  const original = join(root, "original");
  const generated = join(root, "generated");
  await mkdir(join(original, "skills"), { recursive: true });
  await mkdir(join(generated, "skills"), { recursive: true });
  await writeFile(join(original, "run.sh"), "echo hi\n");
  await writeFile(join(generated, "run.sh"), "echo hi\n");
  await chmod(join(generated, "run.sh"), 0o755);
  await writeFile(join(original, "skills/SKILL.md"), "---\na: 1\n---\nBody\n");
  await writeFile(join(generated, "skills/SKILL.md"), "---\na: 2\n---\nBody\n");
  await writeFile(join(original, "README.md"), "One\n");
  await writeFile(join(generated, "README.md"), "Two\n");

  const classified = await classifyDifferences(original, generated, ["skills/SKILL.md", "run.sh", "README.md"]);
  expect(classified).toEqual([
    { class: "frontmatter-only", path: "skills/SKILL.md" },
    { class: "mode-only", path: "run.sh" },
    { class: "content", path: "README.md" },
  ]);
  expect(countDifferenceClasses(classified)).toEqual({ content: 1, formatting: 0, "frontmatter-only": 1, "mode-only": 1 });
});
