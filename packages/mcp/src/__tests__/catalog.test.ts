import { expect, test } from "bun:test";
import { rename, symlink } from "node:fs/promises";
import path from "node:path";

import { openCatalog } from "../catalog";
import { filesystemCatalog } from "../filesystem";
import { digest, fixture, release } from "./fixture";

const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const uri = "skill://skills/example/SKILL.md";
const file = { digest: digest("x"), size: 1, uri };
const skill = {
  frontmatter: { description: "An example.", name: "example" },
  resources: [file],
  uri,
};
const read = () => Promise.resolve(new Uint8Array([120]));
const open = (skills: unknown[], version: string = release.version) =>
  openCatalog(encode({ ...release, schemaVersion: 1, skills, version }), read);

test("reads mixed numeric prereleases and rejects zero-padded numeric identifiers", () => {
  expect(open([skill], "1.2.3-1rc.1").release.version).toBe("1.2.3-1rc.1");
  expect(() => open([skill], "1.2.3-01")).toThrow(
    "Invalid Skillset catalog manifest"
  );
});

test("rejects missing identity, dynamic or incomplete inventories, and unbounded inputs before any read", () => {
  for (const invalid of [
    [],
    [skill, skill],
    [{ ...skill, uri: "skill://skills/demo/SKILL.md" }],
    [{ ...skill, resources: "dynamic" }],
    [{ ...skill, resources: [] }],
    [{ ...skill, resources: [file, file] }],
    [{ ...skill, resources: [{ ...file, size: 16_777_217 }] }],
    [{ ...skill, resources: [{ ...file, digest: "sha256:bad" }] }],
    [{ ...skill, resources: [{ ...file, size: -1 }] }],
    [
      {
        ...skill,
        resources: [
          file,
          ...Array.from({ length: 512 }, (_, i) => ({
            ...file,
            uri: `skill://skills/example/${i}.txt`,
          })),
        ],
      },
    ],
    [{ ...skill, frontmatter: { description: "", name: "example" } }],
  ]) {
    expect(() => open(invalid)).toThrow();
  }
  for (const manifest of [
    null,
    [],
    {},
    { ...release, schemaVersion: 2, skills: [skill] },
    { ...release, commit: "unknown", schemaVersion: 1, skills: [skill] },
  ]) {
    expect(() => openCatalog(encode(manifest), read)).toThrow();
  }
});

test("rejects non-portable manifest names even when the directory agrees", () => {
  for (const name of ["BAD", "two--words", "a".repeat(65)]) {
    const primary = `skill://skills/${name}/SKILL.md`;
    expect(() =>
      open([
        {
          frontmatter: { ...skill.frontmatter, name },
          resources: [{ ...file, uri: primary }],
          uri: primary,
        },
      ])
    ).toThrow("identity");
  }
});

test("verifies primary frontmatter on demand, including metadata irrespective of key order", async () => {
  const frontmatter = {
    ...skill.frontmatter,
    metadata: { author: "Pat", tool: "CLI" },
  };
  const valid =
    "---\nname: example\ndescription: An example.\nmetadata:\n  tool: CLI\n  author: Pat\n---\n\nExample.\n";
  await Promise.all(
    [
      valid,
      valid.replace("An example.", "Different."),
      valid.replace("Pat", "Alex"),
      valid.replace("  author: Pat\n", ""),
      valid.replace("  author: Pat\n", "  author: Pat\n  extra: value\n"),
      valid.replace("name: example", "name: wrong"),
      "Not a skill.\n",
    ].map(async (markdown) => {
      const bytes = new TextEncoder().encode(markdown);
      const entry = {
        frontmatter,
        resources: [{ digest: digest(bytes), size: bytes.length, uri }],
        uri,
      };
      const response = Promise.resolve(bytes);
      let reads = 0;
      const catalog = openCatalog(
        encode({ ...release, schemaVersion: 1, skills: [entry] }),
        () => {
          reads += 1;
          return response;
        }
      );
      expect(catalog.skills).toEqual([entry]);
      expect(reads).toBe(0);
      if (markdown === valid) {
        expect(await catalog.read(uri)).toEqual({
          mimeType: "text/markdown",
          text: valid,
        });
      } else {
        await expect(catalog.read(uri)).rejects.toThrow(
          "Resource unavailable or failed integrity verification"
        );
      }
      expect(reads).toBe(1);
    })
  );
});

test("never resolves path tricks, aliases or resources from another skill", async () => {
  const invalid = [
    "..",
    "%2e%2e",
    "%2Fsecret",
    "%5Csecret",
    "%00",
    "notes%C2%85.txt",
    "assets/diagram%3F.svg",
    "assets/folder%3Afile",
    "aux.txt",
    "cOm%C2%B9.dat",
    "notes.",
    "notes%20",
    "a//b",
    "%41",
    "a?query",
    "a#fragment",
    "abc%",
    "x/../y",
    "./a",
    "a\\b",
  ];
  for (const part of invalid) {
    const resource = { ...file, uri: `skill://skills/example/${part}` };
    expect(() => open([{ ...skill, resources: [file, resource] }])).toThrow();
  }
  expect(() =>
    open([
      {
        ...skill,
        resources: [file, { ...file, uri: "skill://skills/examples/other" }],
      },
    ])
  ).toThrow();
  const catalog = open([skill]);
  expect(await catalog.read("file:///etc/hosts")).toBeUndefined();
  expect(
    await catalog.read("skill://skills/example/%53KILL.md")
  ).toBeUndefined();
});

test("rejects contradictory or incomplete views of nested files", () => {
  const child = { ...file, uri: "skill://skills/example/note/SKILL.md" };
  const nested = {
    frontmatter: { description: "Make a note.", name: "note" },
    resources: [child],
    uri: child.uri,
  };
  expect(() =>
    open([
      { ...skill, resources: [file, { ...child, digest: digest("y") }] },
      nested,
    ])
  ).toThrow("Conflicting");
  expect(() => open([skill, nested])).toThrow("nested");
  expect(() =>
    open([nested, { ...skill, resources: [file, child] }])
  ).not.toThrow();
});

test("a release refuses bytes changed after indexing and never returns unlisted siblings", async () => {
  const built = await fixture();
  const catalog = await filesystemCatalog(built.file);
  const dir = path.join(built.directory, "skills/record");
  const guide = path.join(dir, "references/guide.md");
  const original = await Bun.file(guide).bytes();
  const content = Uint8Array.from(original, (byte) => 255 - byte);
  await Bun.write(guide, content);
  await Bun.write(path.join(dir, "private.txt"), "not listed");
  await expect(
    catalog.read("skill://skills/record/references/guide.md")
  ).rejects.toThrow("integrity");
  expect(
    await catalog.read("skill://skills/record/private.txt")
  ).toBeUndefined();
  expect(await Bun.file(guide).bytes()).toEqual(content);
  expect(await Bun.file(built.file).text()).toBe(built.text);
});

test("rejects a linked resource, a linked directory and a linked manifest even when bytes still match", async () => {
  const built = await fixture();
  const catalog = await filesystemCatalog(built.file);
  const dir = path.join(built.directory, "skills/record");
  const guide = path.join(dir, "references/guide.md");
  const saved = path.join(built.root, "saved.md");
  await rename(guide, saved);
  await symlink(saved, guide);
  await expect(
    catalog.read("skill://skills/record/references/guide.md")
  ).rejects.toThrow("integrity");
  const tests = path.join(dir, "tests");
  await rename(tests, path.join(built.root, "backup"));
  await symlink(path.join(built.root, "backup"), tests, "dir");
  await expect(
    catalog.read("skill://skills/record/tests/sample.txt")
  ).rejects.toThrow("integrity");
  const link = path.join(built.root, "link.json");
  await symlink(built.file, link);
  await expect(filesystemCatalog(link)).rejects.toThrow("regular");
});
