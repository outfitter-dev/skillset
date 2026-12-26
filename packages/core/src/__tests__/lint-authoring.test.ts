import { describe, expect, test } from "bun:test";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { lintFactMeanings, lintFacts, type LintFactEntry, type LintFactId } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { InputValidationError } from "../input-validation-error";
import { briefMissingLintFact } from "../lint-fact-brief";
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
    expect((await validateLintSource(root, "drafts/unknown.json")).errors).toMatchObject([{ file: "drafts/unknown.json", line: 3, message: expect.stringContaining(`rules names "skill/no-such-rule"`), where: "rules" }]);
    expect((await validateLintSource(root, "drafts/none.yaml")).errors).toEqual([{ file: "drafts/none.yaml", message: "drafts/none.yaml does not exist" }]);
    expect((await validateLintSource(root, "lint/none")).errors).toEqual([{ file: "lint/none", message: "lint/none does not exist" }]);
    expect((await validateLintSource(root, "lint")).errors).toEqual([{ file: "lint", message: "lint has no skillset.lint-package.json or skillset.lint-package.yaml" }]);
    await expect(validateLintSource(root, "../elsewhere.yaml")).rejects.toThrow(InputValidationError);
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
    expect(brief.fixture?.files[0]?.text).toContain("property: owner");
  });

  test("says that a fact exists, and proposes nothing", () => {
    const brief = briefMissingLintFact({ intent: "A skill needs a license", kind: "text", name: "license", subject: "skill" });
    expect(brief).toMatchObject({ existing: { id: "skill/license", readAs: "property" }, status: "exists" });
    expect(brief.fixture).toBeUndefined();
    expect(brief.evidence).toBeUndefined();
    expect(brief.next).toBe("Write the rule with property: license. No request is needed.");
    // Asked for as the other kind, it still exists, and the reason says what it is.
    expect(briefMissingLintFact({ intent: "x", kind: "count", name: "license", subject: "skill" }).reason).toContain("already has license, which is a text");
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
