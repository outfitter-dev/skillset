import { describe, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { InputValidationError } from "../input-validation-error";
import { loadLintPolicy, policyFiles } from "../lint-policy-files";

const EMPTY = "version: 1\n";

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await createTestFixtureRoot("lint-policy-");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const load = async (files: Record<string, string>) => loadLintPolicy(await workspace(files));
const extending = (reference: string) => `version: 1\nextends: [${JSON.stringify(reference)}]\n`;

describe("lint policy files", () => {
  test("a workspace without one has no policy", async () => {
    expect(await load({})).toBeUndefined();
  });

  test("paths are relative to the file that names them", async () => {
    const policy = await load({
      "policies/base.json": `{ "version": 1, "rules": { "skill/body-lines": "off" } }`,
      "policies/team/main.yaml": extending("../base.json"),
      "skillset.lint.yaml": extending("./policies/team/main.yaml"),
    }) ?? [];
    expect(policy.map(({ origin }) => origin)).toEqual([
      { kind: "policy", path: "policies/base.json" },
      { kind: "policy", path: "policies/team/main.yaml" },
      { kind: "policy", path: "skillset.lint.yaml" },
    ]);
    expect(policyFiles(policy)).toEqual(["skillset.lint.yaml", "skillset.lint.json", "policies/base.json", "policies/team/main.yaml"]);
  });

  test("a file reached by two spellings is one policy", async () => {
    const policy = await load({
      "p/base.yaml": EMPTY,
      "skillset.lint.yaml": `version: 1\nextends: [./p/base.yaml, ./p/../p/base.yaml]\n`,
    });
    expect(policy).toHaveLength(2);
  });

  test("YAML and JSON give one policy, with patterns in one spelling", async () => {
    const yaml = [
      "version: 1",
      "extends: [strict]",
      "rules:",
      "  skill/body-lines: { max: 80 }",
      "  eval/skill-coverage: off",
      "overrides:",
      "  - files: [./skills/./a/, 'skills/{b,c}/*.md']",
      "    exclude: [skills/a/old/]",
      "    rules: { eval/skill-coverage: { severity: error } }",
    ].join("\n");
    const json = JSON.stringify({
      extends: ["strict"],
      overrides: [{ exclude: ["skills/a/old/**"], files: ["skills/a/**", "skills/{b,c}/*.md"], rules: { "eval/skill-coverage": "error" } }],
      rules: { "eval/skill-coverage": { severity: "off" }, "skill/body-lines": { max: 80 } },
      version: 1,
    }, null, "\t");
    const [fromYaml, fromJson] = await Promise.all([load({ "skillset.lint.yaml": yaml }), load({ "skillset.lint.json": json })]);
    expect(fromYaml?.map(({ policy }) => policy)).toEqual(fromJson?.map(({ policy }) => policy) ?? []);
    expect(fromYaml?.at(-1)?.policy.overrides[0]).toEqual({
      exclude: ["skills/a/old/**"],
      files: ["skills/a/**", "skills/{b,c}/*.md"],
      rules: { "eval/skill-coverage": { severity: "error" } },
    });
  });

  test.each([
    ["two policies", { "skillset.lint.json": "{}", "skillset.lint.yaml": EMPTY }, "found skillset.lint.yaml and skillset.lint.json; keep one lint policy"],
    ["a TypeScript policy", { "skillset.lint.ts": "throw new Error();" }, "skillset.lint.ts: a policy is a .yaml or .json file"],
    ["the .yml spelling", { "skillset.lint.yml": EMPTY }, "skillset.lint.yml: a policy is a .yaml or .json file"],
    ["an extended file of another kind", { "a.md": "", "skillset.lint.yaml": extending("./a.md") }, "a.md: a policy is a .yaml or .json file"],
    ["a missing file", { "skillset.lint.yaml": extending("./a.yaml") }, "skillset.lint.yaml extends ./a.yaml, but a.yaml does not exist"],
    ["a path outside the workspace", { "skillset.lint.yaml": extending("./p/../../a.yaml") }, "which is outside the workspace"],
    ["a Windows path", { "skillset.lint.yaml": extending("./..\\a.yaml") }, "separate directories with /"],
    ["a directory", { "p.yaml/a": "", "skillset.lint.yaml": extending("./p.yaml") }, "p.yaml is a directory"],
    ["a name that is too long", { "skillset.lint.yaml": extending(`./${"a".repeat(300)}.yaml`) }, `a.yaml" can't be read (ENAMETOOLONG)`],
    ["a name that no file can have", { "skillset.lint.yaml": extending("./a\0.yaml") }, `"a\\u0000.yaml" can't be read`],
    ["an error in an extended file", { "a.yaml": "version: 2\n", "skillset.lint.yaml": extending("./a.yaml") }, "lint policy: a.yaml: the policy must have version: 1"],
    ["a cycle", { "skillset.lint.yaml": extending("./skillset.lint.yaml") }, "which is a cycle"],
    ["an empty file", { "skillset.lint.yaml": "" }, "the policy must be a mapping"],
    ["a repeated YAML key", { "skillset.lint.yaml": "version: 1\nversion: 1\n" }, "Map keys must be unique"],
    ["a repeated JSON key", { "skillset.lint.json": `{ "version": 1, "version": 1 }` }, "Map keys must be unique"],
    ["YAML in a JSON file", { "skillset.lint.json": EMPTY }, "invalid JSON"],
    ["an alias without an anchor", { "skillset.lint.yaml": "version: *one\n" }, "skillset.lint.yaml: "],
    ["a tag that YAML does not know", { "skillset.lint.yaml": "version: !one 1\n" }, "Unresolved tag"],
    ["a collection that hides its entries", { "skillset.lint.yaml": "version: 1\nrules: !!omap\n  - skill/body-lines: off\n" }, "rules must be a mapping"],
  ])("%s is an error", async (_name, files, message) => {
    const failure = await load(files).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(InputValidationError);
    expect(String(failure)).toContain(message);
  });

  test("a symbolic link is an error, on the way to a policy too", async () => {
    const root = await workspace({ "real/a.yaml": EMPTY, "skillset.lint.yaml": extending("./linked/a.yaml") });
    await symlink("real", join(root, "linked"));
    await expect(loadLintPolicy(root)).rejects.toThrow("linked is a symbolic link");
  });
});
