import { describe, expect, test } from "bun:test";
import { lstat, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { LINT_PACKAGE_SUBJECTS, lintFactMeanings, lintFacts, parseLintPackage, type LintFactEntry, type LintFactId } from "@skillset/schema";
import YAML from "yaml";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { InputValidationError } from "../input-validation-error";
import { briefMissingLintFact } from "../lint-fact-brief";
import { previewLintDraft } from "../lint-draft";
import { listLintFacts } from "../lint-fact-list";
import { validateLintSource } from "../lint-validation";
import { loadBuildGraph } from "../resolver";
import { DRAFT_PATH, PACKAGE_PATH, UNRENDERABLE, WORKSPACE, WRONG_PACKAGE } from "./lint-draft-fixture";

async function workspace(files: Readonly<Record<string, string>> = WORKSPACE): Promise<string> {
  const root = await createTestFixtureRoot("lint-authoring-");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

/** Every entry under the root with its time and bytes, to show that nothing was written. */
async function tree(root: string, at = ""): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const entry of (await readdir(join(root, at), { withFileTypes: true })).toSorted((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(at, entry.name);
    if (entry.isDirectory()) Object.assign(entries, { [`${path}/`]: "" }, await tree(root, path));
    else entries[path] = `${(await lstat(join(root, path))).mtimeMs} ${await readFile(join(root, path), "utf8")}`;
  }
  return entries;
}

const factOf = (facts: readonly LintFactEntry[], id: LintFactId): LintFactEntry => {
  const found = facts.find((fact) => fact.id === id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};

const BLOCKS_PACKAGE = `version: 1
namespace: blocks
rules:
  blocks/few:
    subject: skill
    when:
      all:
        - { fact: fileCount, gt: 0 }
        - { fact: codeBlockCount, gt: max }
    max: 3
    message: A skill should have few code blocks
    examples:
      - { facts: { fileCount: 1, codeBlockCount: 3 }, expect: pass }
      - { facts: { fileCount: 1, codeBlockCount: 4 }, expect: finding }
`;

describe("listing facts", () => {
  test("lists every fact with its subject, kind, unit, phases, meaning, and what the workspace has", async () => {
    const root = await workspace();
    const before = await tree(root);
    const listing = await listLintFacts(await loadBuildGraph(root));

    expect(listing.status).toBe("complete");
    expect(listing.renderFailure).toBeUndefined();
    expect(listing.facts.map(({ id }) => id)).toEqual((Object.keys(lintFacts) as LintFactId[]).toSorted());
    for (const { id, meaning, name, phases, subject, unit, workspace: presence } of listing.facts) {
      expect(meaning).toBe(lintFactMeanings[id]);
      expect(`${subject}/${name}`).toBe(id);
      expect({ phases, unit }).toEqual({ phases: lintFacts[id].phases, unit: lintFacts[id].unit });
      expect(presence.map(({ phase }) => phase)).toEqual([...phases]);
    }
    expect(factOf(listing.facts, "skill/descriptionCharacters")).toMatchObject({
      kind: "number",
      readAs: "fact",
      workspace: [
        { absent: 0, observed: 11, phase: "source", sample: { owners: ["skill:a1"], sources: [".skillset/skills/a1/SKILL.md"], value: 350 }, unavailable: 0 },
        { absent: 0, observed: 22, phase: "rendered", sample: { artifact: ".agents/skills/a1/SKILL.md", value: 350 }, unavailable: 0 },
      ],
    });
    expect(factOf(listing.facts, "skill/license")).toMatchObject({ kind: "text", readAs: "property", workspace: [{ absent: 11, observed: 0 }, { observed: 0 }] });
    expect(factOf(listing.facts, "skill/headings").readAs).toBe("heading");
    expect(factOf(listing.facts, "workspace/sharedReaderCount").workspace).toMatchObject([{ observed: 3, sample: { sources: [".skillset/shared/alpha.md"], value: 5 } }]);
    // A package rule can't judge a rule file or an eval, so those facts say so.
    expect(factOf(listing.facts, "rules/bodyLines").readAs).toBeUndefined();
    expect(await tree(root)).toEqual(before);
  });

  test("is incomplete, with the error, when the workspace can't be rendered", async () => {
    const root = await workspace(UNRENDERABLE);
    const listing = await listLintFacts(await loadBuildGraph(root));

    expect(listing.status).toBe("incomplete");
    expect(listing.renderFailure?.message).toContain("shared:missing.md");
    // Every definition is still there, and no rendered value reads as zero or as none.
    expect(listing.facts).toHaveLength(Object.keys(lintFacts).length);
    const files = factOf(listing.facts, "skill/fileCount").workspace[0];
    expect(files).toMatchObject({ absent: 0, observed: 0, unavailable: 11 });
    expect(files?.unavailableReason).toContain("shared:missing.md");
    expect(files?.sample).toBeUndefined();
    // What was authored is still read.
    expect(factOf(listing.facts, "skill/descriptionCharacters").workspace[0]).toMatchObject({ observed: 11, phase: "source", unavailable: 0 });
  });
});

describe("checking a draft or a package", () => {
  test("accepts a draft and a package, with every example's outcome", async () => {
    const root = await workspace();
    const before = await tree(root);
    const draft = await validateLintSource(root, DRAFT_PATH);
    expect(draft).toMatchObject({ errors: [], kind: "draft", missingFacts: [], path: DRAFT_PATH, rules: ["markers/alpha", "markers/beta", "skill/description-budget"], status: "valid" });
    expect(draft.examples.map(({ actual, expect: expected, ruleId }) => `${ruleId} ${expected} ${actual}`)).toEqual([
      "markers/alpha finding finding", "markers/alpha pass pass", "markers/beta finding finding", "markers/beta pass pass",
    ]);
    for (const path of ["lint/markers", "lint/markers/", PACKAGE_PATH, join(root, "lint/markers")]) {
      expect(await validateLintSource(root, path)).toMatchObject({ errors: [], kind: "package", rules: ["markers/alpha", "markers/beta"], status: "valid" });
    }
    expect(await tree(root)).toEqual(before);
  });

  test("locates a wrong example by file, setting, and line", async () => {
    const root = await workspace({ ...WORKSPACE, [PACKAGE_PATH]: WRONG_PACKAGE });
    const line = WRONG_PACKAGE.split("\n").findIndex((text) => text.includes("wrong on purpose")) + 1;
    for (const path of [DRAFT_PATH, "lint/markers"]) {
      const report = await validateLintSource(root, path);
      expect(report.status).toBe("invalid");
      expect(report.errors).toEqual([{
        column: 9,
        file: PACKAGE_PATH,
        line,
        message: `rules.markers/beta.examples[2] expects a pass, but heading "Beta Marker" (rendered) is true`,
        where: "rules.markers/beta.examples[2]",
      }]);
      // The other examples are still shown, so a nearby one that holds is visible beside the wrong one.
      expect(report.examples.filter(({ problem }) => problem === undefined)).toHaveLength(4);
    }
  });

  test("locates a setting, a syntax error, and a file that isn't there", async () => {
    const root = await workspace({
      ...WORKSPACE,
      "drafts/level.yaml": "version: 1\nrules:\n  skill/body-lines:\n    severity: loud\n",
      "drafts/syntax.yaml": "version: 1\nrules:\n  skill/body-lines: [\n",
      "drafts/extends.yaml": "version: 1\nextends: [strict]\nrules:\n  skill/body-lines: error\n",
      "drafts/unknown.json": `{\n  "version": 1,\n  "rules": {\n    "skill/no-such-rule": "error"\n  }\n}\n`,
    });
    expect((await validateLintSource(root, "drafts/level.yaml")).errors).toEqual([{
      column: 15,
      file: "drafts/level.yaml",
      line: 4,
      message: expect.stringContaining("rules.skill/body-lines.severity must be"),
      where: "rules.skill/body-lines.severity",
    }]);
    expect((await validateLintSource(root, "drafts/syntax.yaml")).errors).toMatchObject([{ column: 1, file: "drafts/syntax.yaml", line: 4 }]);
    expect((await validateLintSource(root, "drafts/extends.yaml")).errors).toMatchObject([{ file: "drafts/extends.yaml", message: expect.stringContaining("can't have extends") }]);
    expect((await validateLintSource(root, "drafts/unknown.json")).errors).toMatchObject([{ file: "drafts/unknown.json", line: 4, message: expect.stringContaining(`rules names "skill/no-such-rule"`), where: "rules.skill/no-such-rule" }]);
    expect((await validateLintSource(root, "drafts/none.yaml")).errors).toEqual([{ file: "drafts/none.yaml", message: "drafts/none.yaml does not exist" }]);
    expect((await validateLintSource(root, "lint/none")).errors).toEqual([{ file: "lint/none", message: "lint/none does not exist" }]);
    expect((await validateLintSource(root, "lint")).errors).toEqual([{ file: "lint", message: "lint has no skillset.lint-package.json or skillset.lint-package.yaml" }]);
    await expect(validateLintSource(root, "../elsewhere.yaml")).rejects.toThrow(InputValidationError);
  });

  test("reads the manifest it is given, and never the other kind in its place", async () => {
    const json = "lint/markers/skillset.lint-package.json";
    const root = await workspace();
    const missing = { errors: [{ file: json, message: `${json} does not exist` }], examples: [], kind: "package", path: json, rules: [], status: "invalid" };
    expect(await validateLintSource(root, json)).toMatchObject(missing);
    expect((await validateLintSource(root, "lint/none/skillset.lint-package.yaml")).errors).toEqual([
      { file: "lint/none/skillset.lint-package.yaml", message: "lint/none/skillset.lint-package.yaml does not exist" },
    ]);

    // A link or a directory with that name is not a manifest either, whatever is in it.
    await symlink("skillset.lint-package.yaml", join(root, json));
    expect((await validateLintSource(root, json)).errors).toEqual([{ file: json, message: `${json} is a symbolic link; a lint policy must be a regular file` }]);
    const directory = await workspace({ [`${json}/skillset.lint-package.yaml`]: WORKSPACE[PACKAGE_PATH] ?? "" });
    expect((await validateLintSource(directory, json)).errors).toEqual([{ file: json, message: `${json} is a directory; a lint policy must be a regular file` }]);

    // Two manifests are still an error, whichever way the package is given.
    const both = await workspace({ ...WORKSPACE, [json]: JSON.stringify(YAML.parse(WORKSPACE[PACKAGE_PATH] ?? "")) });
    for (const path of ["lint/markers", json, PACKAGE_PATH]) {
      expect((await validateLintSource(both, path)).errors).toMatchObject([{ message: `found ${json} and ${PACKAGE_PATH}; keep one manifest` }]);
    }
  });

  test("checks a package at the workspace root, and nothing outside it", async () => {
    const root = await workspace({ "skillset.lint-package.yaml": WORKSPACE[PACKAGE_PATH] ?? "", "lint/note.txt": "" });
    const link = join(await workspace({}), "link");
    await symlink(root, link);
    for (const [from, path] of [[root, "."], [root, "./"], [root, "lint/.."], [root, root], [link, "."]] as const) {
      expect(await validateLintSource(from, path)).toMatchObject({ errors: [], kind: "package", path: ".", rules: ["markers/alpha", "markers/beta"], status: "valid" });
    }
    for (const path of ["..", "../", "lint/../..", dirname(root), `../${root.split("/").at(-1)}-other`]) {
      await expect(validateLintSource(root, path)).rejects.toThrow("is outside the workspace");
    }
    expect((await validateLintSource(await workspace(), ".")).errors).toMatchObject([{ file: ".", message: expect.stringContaining("has no skillset.lint-package.json") }]);
  });

  test("locates invalid JSON, which stays strict", async () => {
    const cases = {
      comment: [`{\n  "version": 1, // the first\n  "rules": {}\n}\n`, 2, 17],
      empty: ["", 1, 1],
      "missing-comma": [`{\r\n  "version": 1\r\n  "rules": {}\r\n}\r\n`, 3, 3],
      "trailing-comma": [`{\n  "version": 1,\n  "rules": { "skill/body-lines": "error", }\n}\n`, 3, 43],
      unclosed: [`{\n  "version": 1`, 2, 15],
    } as const;
    const root = await workspace(Object.fromEntries(Object.entries(cases).flatMap(([name, [text]]) => [
      [`drafts/${name}.json`, text],
      [`lint/${name}/skillset.lint-package.json`, text],
    ])));
    for (const [name, [, line, column]] of Object.entries(cases)) {
      for (const [path, file] of [[`drafts/${name}.json`, `drafts/${name}.json`], [`lint/${name}`, `lint/${name}/skillset.lint-package.json`]] as const) {
        const { errors } = await validateLintSource(root, path);
        expect(errors).toEqual([{ column, file, line, message: expect.stringMatching(/^invalid JSON: /u) }]);
      }
    }
  });

  test("gives the full key of a problem inside a preset, and of a key or an item that a message names", async () => {
    const markers = WORKSPACE[PACKAGE_PATH] ?? "";
    const preset = (body: string) => `${markers}presets:\n  markers/base: {}\n  markers/strict:\n    rules:\n      markers/alpha: error\n${body}`;
    const counted = BLOCKS_PACKAGE.replace(/ {4}when:[^]*? {4}max/u, "    count: fileCount\n    max");
    // `@@` stands before the place of the problem, and is not in the file.
    const cases: readonly (readonly [marked: string, where: string])[] = [
      [preset("    extends:\n      - markers/base\n      - @@markers/gone\n"), "presets.markers/strict.extends[1]"],
      [preset("      markers/beta: { severity: @@loud }\n"), "presets.markers/strict.rules.markers/beta.severity"],
      [preset("      @@markers/gone: error\n"), "presets.markers/strict.rules.markers/gone"],
      [preset("    overrides:\n      - files: [a/**]\n        rules:\n          markers/beta: { severity: @@loud }\n"), "presets.markers/strict.overrides[0].rules.markers/beta.severity"],
      [preset("    overrides:\n      - files:\n          - a/**\n          - @@/b\n        rules: {}\n"), "presets.markers/strict.overrides[0].files[1]"],
      [preset("    @@packages: {}\n"), "presets.markers/strict.packages"],
      [`${markers}presets:\n  markers/base: {}\n  markers/alpha: @@{ rules: {} }\n`, "presets.markers/alpha"],
      [counted.replace("codeBlockCount: 3", "@@gone: 3"), "rules.blocks/few.examples[0].facts.gone"],
      [BLOCKS_PACKAGE.replace("    max: 3", "    max: 3\n    @@owner: me"), "rules.blocks/few.owner"],
    ];
    for (const [marked, where] of cases) {
      const manifest = marked.replace("@@", "");
      const before = marked.slice(0, marked.indexOf("@@")).split("\n");
      const name = manifest === marked ? "" : /namespace: (\w+)/u.exec(manifest)?.[1] ?? "";
      const file = `lint/${name}/skillset.lint-package.yaml`;
      const root = await workspace({ [file]: manifest, "drafts/one.yaml": `version: 1\npackages:\n  ${name}: ../lint/${name}\nrules:\n  skill/body-lines: error\n` });
      for (const path of [`lint/${name}`, "drafts/one.yaml"]) {
        expect((await validateLintSource(root, path)).errors).toMatchObject([{ column: (before.at(-1)?.length ?? 0) + 1, file, line: before.length, where }]);
      }
    }
  });

  test("names a fact that a rule reads and Skillset does not measure", async () => {
    const root = await workspace({
      ...WORKSPACE,
      "lint/blocks/skillset.lint-package.yaml": BLOCKS_PACKAGE,
      "drafts/blocks.yaml": "version: 1\npackages:\n  blocks: ../lint/blocks\nrules:\n  blocks/few: warning\n",
    });
    for (const path of ["drafts/blocks.yaml", "lint/blocks"]) {
      const report = await validateLintSource(root, path);
      expect(report.status).toBe("invalid");
      expect(report.rules).toEqual([]);
      expect(report.errors).toEqual([{
        column: 19,
        file: "lint/blocks/skillset.lint-package.yaml",
        line: 9,
        message: expect.stringContaining(`names "codeBlockCount", which a skill does not have`),
        where: "rules.blocks/few.when.all[1].fact",
      }]);
      // Only the name that doesn't exist. fileCount does.
      expect(report.missingFacts).toEqual([{ file: "lint/blocks/skillset.lint-package.yaml", kind: "count", name: "codeBlockCount", ruleId: "blocks/few", subject: "skill" }]);
    }
  });

  test("names a missing text, and a missing count that a count rule reads", async () => {
    const rule = (name: string, reads: string) =>
      `  blocks/${name}:\n    subject: plugin\n    ${reads}\n    message: x\n    examples: []\n`;
    const root = await workspace({
      "lint/blocks/skillset.lint-package.yaml": `version: 1\nnamespace: blocks\nrules:\n${
        rule("owner", "when: { not: { property: owner, present: true } }")
      }${rule("size", "count: fileSize\n    max: 1")}`,
    });
    expect((await validateLintSource(root, "lint/blocks")).missingFacts.map(({ kind, name, ruleId, subject }) => [ruleId, subject, name, kind])).toEqual([
      ["blocks/owner", "plugin", "owner", "text"],
      ["blocks/size", "plugin", "fileSize", "count"],
    ]);
  });

  test("reads every package of a draft that already has a problem", async () => {
    const root = await workspace({
      ...WORKSPACE,
      "lint/broken/skillset.lint-package.yaml": "version: 2\nnamespace: broken\n",
      "lint/markers/skillset.lint-package.yaml": WRONG_PACKAGE,
      "lint/blocks/skillset.lint-package.yaml": BLOCKS_PACKAGE,
      // The draft stops at the first of these, in order of their names.
      "drafts/all.yaml": "version: 1\npackages:\n  broken: ../lint/broken\n  gone: ../lint/gone\n  blocks: ../lint/blocks\n  markers: ../lint/markers\nrules:\n  markers/alpha: warning\n",
    });
    const report = await validateLintSource(root, "drafts/all.yaml");
    expect(report.errors.map(({ file, message }) => [file, message.slice(0, 40)])).toEqual([
      ["lint/blocks/skillset.lint-package.yaml", `rules.blocks/few.when.all[1].fact names `],
      ["lint/broken/skillset.lint-package.yaml", "the package has version 2, and this Skil"],
      ["drafts/all.yaml", "packages.gone is lint/gone, which has no"],
      [PACKAGE_PATH, "rules.markers/beta.examples[2] expects a"],
    ]);
    expect(report.missingFacts.map(({ name }) => name)).toEqual(["codeBlockCount"]);
    expect(report.examples).toHaveLength(5);
  });

  test("refuses presets that extend each other, as a preview does", async () => {
    const presets = `presets:\n  markers/a: { extends: [markers/b] }\n  markers/b:\n    extends: [markers/a]\n`;
    const manifest = `${WORKSPACE[PACKAGE_PATH]}${presets}`;
    const root = await workspace({ ...WORKSPACE, [PACKAGE_PATH]: manifest });
    const cycle = "markers/a extends markers/b extends markers/a, which is a cycle";
    await expect(previewLintDraft(await loadBuildGraph(root), { draftPath: DRAFT_PATH })).rejects.toThrow(cycle);
    for (const path of [DRAFT_PATH, "lint/markers"]) {
      const report = await validateLintSource(root, path);
      expect(report.status).toBe("invalid");
      expect(report.errors).toEqual([{
        column: 25,
        file: PACKAGE_PATH,
        line: manifest.split("\n").findIndex((text) => text.includes("markers/a: {")) + 1,
        message: cycle,
        where: "presets.markers/a.extends",
      }]);
    }
  });

  test("locates a problem in a pinned package in that package's own manifest", async () => {
    const manifestPath = "node_modules/@team/rules/skillset.lint-package.yaml";
    const pinned = (manifest: string, namespace: string, version = "1.2.0") => ({
      "node_modules/@team/rules/package.json": JSON.stringify({ name: "@team/rules", version }),
      [manifestPath]: manifest,
      "drafts/pinned.yaml": `version: 1\npackages:\n  ${namespace}: { name: "@team/rules", version: 1.2.0 }\nrules:\n  skill/body-lines: error\n`,
    });
    const wrong = await validateLintSource(await workspace(pinned(WRONG_PACKAGE, "markers")), "drafts/pinned.yaml");
    expect(wrong.errors).toEqual([{
      column: 9,
      file: manifestPath,
      line: WRONG_PACKAGE.split("\n").findIndex((text) => text.includes("wrong on purpose")) + 1,
      message: expect.stringContaining("rules.markers/beta.examples[2] expects a pass"),
      where: "rules.markers/beta.examples[2]",
    }]);

    const missing = await validateLintSource(await workspace(pinned(BLOCKS_PACKAGE, "blocks")), "drafts/pinned.yaml");
    expect(missing.errors).toMatchObject([{ file: manifestPath, line: 9, where: "rules.blocks/few.when.all[1].fact" }]);
    expect(missing.missingFacts).toEqual([{ file: manifestPath, kind: "count", name: "codeBlockCount", ruleId: "blocks/few", subject: "skill" }]);

    // What another version holds says nothing about the pinned one, so only the pin is a problem.
    const other = await validateLintSource(await workspace(pinned(BLOCKS_PACKAGE, "blocks", "1.3.0")), "drafts/pinned.yaml");
    expect(other.errors).toMatchObject([{ file: "drafts/pinned.yaml", line: 3, message: expect.stringContaining("packages.blocks pins @team/rules 1.2.0, but"), where: "packages.blocks" }]);
    expect(other.missingFacts).toEqual([]);
  });

  test("answers alike for every link, and never says what is behind one", async () => {
    const outside = await workspace({ "real/skillset.lint-package.yaml": WRONG_PACKAGE, "file.yaml": "version: 1\n" });
    const root = await workspace();
    for (const [name, target] of [["directory", "real"], ["file", "file.yaml"], ["nothing", "none"]] as const) {
      await symlink(join(outside, target), join(root, "lint", name));
    }
    await symlink(outside, join(root, "lint/parent"));
    const seen = async (path: string, link = path) => JSON.parse(JSON.stringify(await validateLintSource(root, path)).replaceAll(path, "<path>").replaceAll(link, "<link>"));
    const nothing = await seen("lint/nothing");
    expect(nothing).toMatchObject({ errors: [{ file: "<path>", message: "<path> is a symbolic link; a lint policy must be a regular file" }], kind: "draft", rules: [], status: "invalid" });
    expect(await seen("lint/directory")).toEqual(nothing);
    expect(await seen("lint/file")).toEqual(nothing);
    const below = await seen("lint/parent/none", "lint/parent");
    expect(below.errors[0].message).toBe("<link> is a symbolic link; a lint policy must be a regular file");
    expect(await seen("lint/parent/real", "lint/parent")).toEqual(below);
  });
});

describe("a brief for a missing fact", () => {
  const INTENT = "A skill should not have more than three code blocks: they bury the prose.";

  test("keeps the intent, says why no fact answers it, and proposes a fixture that fails for that reason alone", async () => {
    const brief = briefMissingLintFact({ intent: `  ${INTENT}\n`, kind: "count", name: "codeBlockCount", subject: "skill" });

    expect(brief).toMatchObject({ intent: INTENT, requested: { kind: "count", name: "codeBlockCount" }, status: "missing", subject: "skill" });
    expect(brief.reason).toBe("A skill has no fact named codeBlockCount. A condition reads only the facts that Skillset measures, and a rule can't compute one of its own or read a file.");
    expect(brief.subjectFacts.map(({ name }) => name)).toEqual(["bodyCharacters", "bodyLines", "description", "descriptionCharacters", "discoveryCharacters", "fileCount", "headings", "license"]);
    expect(brief.existing).toBeUndefined();
    expect(brief.evidence).toHaveLength(6);
    expect(brief.next).toContain("Don't write it against another fact as a stand-in.");
    expect(brief.fixture?.files.map(({ path }) => path)).toEqual([
      "proposals/code-block-count/skillset.lint-package.yaml",
      "proposals/code-block-count/draft.yaml",
    ]);
    // The manifest carries the intent as its message, one example of each kind, and no fact but the missing one.
    const manifest = brief.fixture?.files[0]?.text ?? "";
    expect(manifest).toContain(`message: "${INTENT}"`);
    expect(manifest).toContain("expect: pass");
    expect(manifest).toContain("expect: finding");
    expect(manifest.match(/fact: \w+/gu)).toEqual(["fact: codeBlockCount"]);

    // The brief wrote nothing. Put its files in a workspace by hand, and the check stops with the error it promised.
    const root = await workspace();
    const before = await tree(root);
    expect(Object.keys(before).some((path) => path.startsWith("proposals"))).toBe(false);
    for (const { path, text } of brief.fixture?.files ?? []) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    expect(brief.fixture?.command).toBe("skillset trial check proposals/code-block-count");
    for (const path of ["proposals/code-block-count", "proposals/code-block-count/draft.yaml"]) {
      const report = await validateLintSource(root, path);
      expect(report.errors.map(({ message }) => message)).toEqual([brief.fixture?.expectedError ?? ""]);
      expect(report.missingFacts).toMatchObject([{ kind: "count", name: "codeBlockCount", ruleId: "proposed/code-block-count", subject: "skill" }]);
    }
  });

  test("proposes a property test for a text, for any subject a package rule has", () => {
    const brief = briefMissingLintFact({ intent: "A plugin needs an owner", kind: "text", name: "owner", subject: "plugin" });
    expect(brief.fixture?.expectedError).toBe(`rules.proposed/owner.when.property names "owner", which a plugin does not have; a plugin has none`);
    // The whole manifest, so that nothing in it but the missing fact can be what stops it.
    expect(YAML.parse(brief.fixture?.files[0]?.text ?? "")).toEqual({
      version: 1,
      namespace: "proposed",
      rules: {
        "proposed/owner": {
          subject: "plugin",
          when: { property: "owner", present: false },
          message: "A plugin needs an owner",
          examples: [
            { name: "without the value", properties: { owner: null }, expect: "finding" },
            { name: "with the value", properties: { owner: "example" }, expect: "pass" },
          ],
        },
      },
    });
  });

  test("says to add a phase when the fact turns out to have two", () => {
    for (const [kind, two] of [["count", "bodyCharacters"], ["text", "license"]] as const) {
      const { fixture } = briefMissingLintFact({ intent: "x", kind, name: "newFact", subject: "skill" });
      expect(fixture?.doneWhen).toStartWith("If newFact is measured both as authored and as rendered, add phase: source or phase: rendered beside it in the condition first");
      // Stand in for the day the fact is measured in both phases, with one that is.
      const manifest = (fixture?.files[0]?.text ?? "").replaceAll("newFact", two);
      expect(() => parseLintPackage(YAML.parse(manifest))).toThrow("must give a phase, source or rendered");
      expect(() => parseLintPackage(YAML.parse(manifest.replace(`: ${two}\n`, `: ${two}\n      phase: rendered\n`)))).not.toThrow();
    }
  });

  test("says that a fact exists, and proposes nothing", () => {
    const brief = briefMissingLintFact({ intent: "A skill needs a license", kind: "text", name: "license", subject: "skill" });
    expect(brief).toMatchObject({ existing: { id: "skill/license", readAs: "property" }, status: "exists" });
    expect(brief.fixture).toBeUndefined();
    expect(brief.evidence).toBeUndefined();
    expect(brief.next).toBe("Write the rule with property: license, and phase: source or phase: rendered. No request is needed.");
  });

  test("never says to write a rule with a fact that can't answer the kind of question asked", () => {
    const ask = (kind: "count" | "text", name: string) => briefMissingLintFact({ intent: "x", kind, name, subject: "skill" });
    for (const subject of LINT_PACKAGE_SUBJECTS) {
      for (const { kind: has, name } of briefMissingLintFact({ intent: "x", kind: "count", name: "noSuchFact", subject }).subjectFacts) {
        for (const kind of ["count", "text"] as const) {
          const { existing, fixture, next, status } = briefMissingLintFact({ intent: "x", kind, name, subject });
          const answers = has === (kind === "count" ? "number" : "text");
          expect([subject, name, kind, status]).toEqual([subject, name, kind, answers ? "exists" : "other-kind"]);
          expect(next.startsWith("Write the rule with")).toBe(answers);
          expect([existing?.name, fixture]).toEqual([name, undefined]);
        }
      }
    }
    const headings = ask("count", "headings");
    expect(headings.reason).toContain("`heading: <text>` finds a skill whose body has a heading with exactly that text. It can't answer this question, because it gives no number to compare.");
    expect(headings.next).toContain("Don't write the rule against headings as a stand-in.");
    expect(headings.next).toContain("run skillset trial brief skill/<new name> --kind count");
    expect(headings.subjectFacts).not.toBeEmpty();
    expect(ask("count", "license").reason).toContain("already has license, which is a text");
    expect(ask("count", "license").reason).toContain("`property: license` tests whether the text is there, or is one you give. It can't answer this question, because it gives no number to compare.");
    expect(ask("text", "fileCount").reason).toContain("`fact: fileCount` compares the count with a number. It can't answer this question, because it gives no text to test.");
  });

  test("refuses a request it can't state", () => {
    const ask = (request: Partial<Parameters<typeof briefMissingLintFact>[0]>) => () =>
      briefMissingLintFact({ intent: "x", kind: "count", name: "codeBlockCount", subject: "skill", ...request });
    expect(ask({ intent: "  " })).toThrow("say what the rule should catch");
    expect(ask({ subject: "rules" })).toThrow("a rule in a package judges a plugin, a skill, or the workspace");
    expect(ask({ name: "code-block-count" })).toThrow("name the fact as the others are named");
    expect(ask({ kind: "headings" as "count" })).toThrow("a fact is a count or a text");
    expect(ask({ name: "has space" })).toThrow(InputValidationError);
  });
});
