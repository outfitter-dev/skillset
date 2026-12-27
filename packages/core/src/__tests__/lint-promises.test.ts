import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { LintPromiseOutcome } from "@skillset/schema";

import { createTestFixtureRoot } from "../../../../scripts/test-helpers/fixture-root";
import { previewLintDraft } from "../lint-draft";
import { validateLintSource } from "../lint-validation";
import { loadBuildGraph } from "../resolver";

const MANIFEST = "lint/catalog/skillset.lint-package.yaml";
const POLICY = "skillset.lint.yaml";

/** A rule that a catalog description says when to use the skill, with one good example of 380 characters. */
const catalog = (example: string, presets = "", severity = "warning") => `version: 1
namespace: catalog
rules:
  catalog/described:
    subject: skill
    when: { property: description, phase: source, present: false }
    severity: ${severity}
    message: A skill should say when to use it
    examples:
      - { properties: { description: null }, expect: finding }
      - { name: a full entry, properties: { description: ${"Use it. ".repeat(48).slice(0, 379)}x }, expect: pass${example} }
${presets}`;

const WHOLE = ", facts: { bodyCharacters: 900, bodyLines: 30 }";
const PRESETS = "presets:\n  catalog/short:\n    rules:\n      skill/description-budget: { max: 300 }\n  catalog/team:\n    extends: [catalog/short]\n";

async function workspace(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await createTestFixtureRoot("lint-promises-");
  for (const [path, content] of Object.entries({
    "skillset.yaml": "compile:\n  targets: [claude, codex]\n",
    ".skillset/skills/deploy/SKILL.md": "---\nname: deploy\ndescription: Use to deploy.\n---\n\nDeploy.\n",
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const only = (promises: readonly LintPromiseOutcome[]): LintPromiseOutcome => {
  const [promise, ...rest] = promises;
  if (promise === undefined || rest.length > 0) throw new Error(`expected one promise, got ${promises.length}`);
  return promise;
};

/** The one promise of the catalog, judged by a workspace policy that extends its team preset. */
const underPolicy = async (example: string, policy = "") => {
  const root = await workspace({
    [MANIFEST]: catalog(example, PRESETS),
    [POLICY]: `version: 1\npackages: { catalog: ./lint/catalog }\nextends: [catalog/team]\n${policy}`,
  });
  const report = await validateLintSource(root, POLICY);
  return { promise: only(report.promises), report };
};

describe("an example that promises to satisfy the whole policy", () => {
  test("is a local example without the promise, whatever the presets set", async () => {
    const report = await validateLintSource(await workspace({ [MANIFEST]: catalog("", PRESETS) }), "lint/catalog");
    expect(report).toMatchObject({ errors: [], promises: [], status: "valid" });
  });

  test("breaks when a preset of its package sets a tighter limit, with both rules, the chain, and the value", async () => {
    const root = await workspace({ [MANIFEST]: catalog(", promise: policy", PRESETS) });
    const report = await validateLintSource(root, "lint/catalog");
    expect(report.status).toBe("invalid");
    expect(report.promises.map(({ policy, state }) => [policy, state])).toEqual([["catalog/short", "conflict"], ["catalog/team", "conflict"]]);
    expect(report.promises[1]).toMatchObject({
      conflicts: [{
        chain: ["catalog/team", "catalog/short"],
        max: 300,
        origin: { kind: "package", namespace: "catalog", preset: "catalog/short" },
        ruleId: "skill/description-budget",
        severity: "warning",
        target: "any",
        witness: [
          { fact: "skill/descriptionCharacters", phase: "source", value: 380 },
          { fact: "skill/descriptionCharacters", phase: "rendered", value: 380 },
        ],
      }],
      index: 1,
      name: "a full entry",
      ruleId: "catalog/described",
    });
    expect(report.errors[1]).toMatchObject({
      file: MANIFEST,
      line: 11,
      message: "rules.catalog/described.examples[1] promises to satisfy a whole policy, but under catalog/team skill/description-budget reports it: descriptionCharacters is 380, over the limit of 300 (set by catalog/short; catalog/team extends catalog/short)",
      where: "rules.catalog/described.examples[1]",
    });
  });

  test("is judged by the package's defaults when it has no preset", async () => {
    const root = await workspace({ [MANIFEST]: catalog(`${WHOLE}, promise: policy`) });
    const { promises, status } = await validateLintSource(root, "lint/catalog");
    expect(status).toBe("valid");
    expect(only(promises)).toMatchObject({ outside: ["skill/duplicate-description"], policy: "the defaults of catalog", state: "holds", unknown: [] });
  });

  test("is inconclusive when it leaves out a value that a rule of the policy reads", async () => {
    const root = await workspace({ [MANIFEST]: catalog(", promise: policy") });
    const { promises, status } = await validateLintSource(root, "lint/catalog");
    expect(status).toBe("valid");
    expect(only(promises)).toMatchObject({
      state: "inconclusive",
      unknown: [
        { reason: "the example doesn't give bodyCharacters (source)", ruleId: "skill/body-characters", why: "value" },
        { reason: "the example doesn't give bodyLines (source)", ruleId: "skill/body-lines", why: "value" },
      ],
    });
  });

  test("counts the body it gives, and a condition of another rule in the package", async () => {
    const extra = `  catalog/no-notes:
    subject: skill
    when: { heading: Notes, phase: rendered }
    severity: error
    message: Notes belong in references
    examples:
      - { body: "## Notes\\n", expect: finding }
      - { body: "## Usage\\n", expect: pass }
`;
    const root = await workspace({ [MANIFEST]: `${catalog(`, body: "## Usage\\n\\n## Notes\\n", promise: policy`)}${extra}` });
    expect(only((await validateLintSource(root, "lint/catalog")).promises)).toMatchObject({
      conflicts: [{
        chain: [],
        message: `Notes belong in references: heading "Notes"`,
        ruleId: "catalog/no-notes",
        severity: "error",
        witness: [{ fact: "skill/headings", phase: "rendered", value: "Notes" }],
      }],
      unknown: [],
    });
  });

  /** The catalog's promise beside one more rule of the same package. */
  const beside = async (example: string, rule: string) => {
    const root = await workspace({ [MANIFEST]: `${catalog(`${example}, promise: policy`)}  catalog/other:\n    subject: skill\n    severity: warning\n    message: Not like this\n${rule}` });
    return only((await validateLintSource(root, "lint/catalog")).promises);
  };

  test("reads one value for each fact, and none when a source count and the text disagree", async () => {
    const promise = await beside(`, facts: { bodyCharacters: 100 }, body: ${"a".repeat(600)}`, `    when: { all: [{ fact: bodyCharacters, phase: source, gt: 500 }, { fact: bodyCharacters, phase: rendered, lt: 300 }] }
    examples:
      - { facts: { bodyCharacters: { source: 600, rendered: 100 } }, expect: finding }
      - { facts: { bodyCharacters: 100 }, expect: pass }
`);
    expect(promise).toMatchObject({
      conflicts: [],
      state: "inconclusive",
      unknown: [
        { reason: "the example gives bodyCharacters as 100, but its text has 600", ruleId: "catalog/other", why: "value" },
        { reason: "the example gives bodyCharacters as 100, but its text has 600", ruleId: "skill/body-characters", why: "value" },
      ],
    });
    // Rendering can change the text, so a rendered count that differs is not a contradiction.
    const rendered = await beside(`, facts: { bodyCharacters: { source: 2, rendered: 7 } }, body: "a\\n"`, `    when: { fact: bodyCharacters, phase: rendered, gt: 5 }
    examples:
      - { facts: { bodyCharacters: 9 }, expect: finding }
      - { facts: { bodyCharacters: 1 }, expect: pass }
`);
    expect(rendered).toMatchObject({ conflicts: [{ ruleId: "catalog/other", witness: [{ phase: "rendered", value: 7 }] }], unknown: [] });
  });

  test("is inconclusive when it says that a value another rule compares does not exist", async () => {
    const under = async (when: string, good: string, bad: string) => {
      const manifest = catalog(`${WHOLE}, promise: policy`).replace("x }, expect: pass", "x, license: null }, expect: pass");
      const root = await workspace({ [MANIFEST]: `${manifest}  catalog/licensed:
    subject: skill
    when: { property: license, phase: source, ${when} }
    severity: warning
    message: Not this license
    examples:
      - { properties: { license: ${bad} }, expect: finding }
      - { properties: { license: ${good} }, expect: pass }
` });
      return only((await validateLintSource(root, "lint/catalog")).promises);
    };
    expect(await under("equals: MIT", "ISC", "MIT")).toMatchObject({
      conflicts: [],
      state: "inconclusive",
      unknown: [{ reason: "the example says license does not exist, so the rule leaves it out", ruleId: "catalog/licensed", why: "value" }],
    });
    // A rule about whether it exists can still tell.
    expect((await under("present: true", "null", "MIT")).state).toBe("holds");
    expect((await under("present: false", "MIT", "null")).state).toBe("conflict");
  });

  test("counts a body with Windows line endings as lint does", async () => {
    const { promise } = await underPolicy(`, body: "a\\r\\nb\\r\\n", promise: policy`, "rules: { skill/description-budget: { max: 400 }, skill/body-characters: { max: 4 } }\n");
    expect(promise.state).toBe("holds");
  });

  test("makes no promise under a policy that turns its own rule off", async () => {
    const { promises } = await validateLintSource(await workspace({ [MANIFEST]: catalog(", promise: policy", "", "off") }), "lint/catalog");
    expect(promises).toEqual([]);
  });

  test("can't be made for a finding or with options, and a path needs the promise", async () => {
    const cases = [
      [catalog("").replace("expect: finding }", "expect: finding, promise: policy }"), "promise needs expect: pass"],
      [catalog(", promise: always"), "promise must be policy"],
      [catalog(", path: a.md"), "path is read only with promise: policy"],
      [catalog(", promise: policy, path: ../a.md"), "path must be a file from the workspace root"],
      [catalog(", promise: policy, options: { max: 3 }"), "options can't be set with a promise"],
    ] as const;
    for (const [manifest, message] of cases) {
      const { errors } = await validateLintSource(await workspace({ [MANIFEST]: manifest }), "lint/catalog");
      expect(errors).toMatchObject([{ file: MANIFEST, message: expect.stringContaining(message) }]);
    }
  });
});

describe("a promise under the workspace's policy", () => {
  const override = (files: string, rules: string) => `overrides:\n  - files: [${files}]\n    rules: { ${rules} }\n`;
  const raise = override(".skillset/skills/deploy/**", "skill/description-budget: { max: 400 }");

  test("breaks through every preset the policy extends", async () => {
    const { promise, report } = await underPolicy(", promise: policy");
    expect(report).toMatchObject({ kind: "policy", path: POLICY, status: "invalid" });
    expect(promise).toMatchObject({ conflicts: [{ chain: [POLICY, "catalog/team", "catalog/short"] }], policy: POLICY });
    expect(report.errors).toMatchObject([{ file: MANIFEST, line: 11 }]);
  });

  test("holds when the policy sets the limit again after its presets", async () => {
    const { promise, report } = await underPolicy(`${WHOLE}, promise: policy`, "rules: { skill/description-budget: { max: 400 } }\n");
    expect(promise.state).toBe("holds");
    expect(report.status).toBe("valid");
  });

  test("holds at a path where an override raises the limit, and breaks at another", async () => {
    const at = (path: string) => underPolicy(`${WHOLE}, promise: policy, path: ${path}`, raise);
    expect((await at(".skillset/skills/deploy/SKILL.md")).promise.state).toBe("holds");
    expect((await at(".skillset/skills/other/SKILL.md")).promise).toMatchObject({ conflicts: [{ max: 300 }], path: ".skillset/skills/other/SKILL.md", state: "conflict" });
  });

  test("is inconclusive without a path when an override decides, and the policy stays valid", async () => {
    const { promise, report } = await underPolicy(`${WHOLE}, promise: policy`, raise);
    expect(promise).toMatchObject({
      conflicts: [],
      state: "inconclusive",
      unknown: [{ reason: expect.stringContaining("an override decides"), ruleId: "skill/description-budget", why: "scope" }],
    });
    expect(report.status).toBe("valid");
  });

  test("breaks without a path when every scope reports it", async () => {
    const { promise } = await underPolicy(`${WHOLE}, promise: policy`, override(".skillset/skills/deploy/**", "skill/description-budget: { max: 200, severity: error }"));
    expect(promise).toMatchObject({ conflicts: [{ ruleId: "skill/description-budget" }], state: "conflict" });
  });

  test("does not join two scopes that no one path is in", async () => {
    const scopes = `overrides:
  - { files: [.skillset/skills/a/**], rules: { catalog/described: off } }
  - { files: [.skillset/skills/b/**], rules: { skill/description-budget: off } }
`;
    const at = async (path: string) => (await underPolicy(`${WHOLE}, promise: policy, path: ${path}`, scopes)).report.promises;
    const root = await workspace({
      [MANIFEST]: catalog(`${WHOLE}, promise: policy, path: .skillset/skills/a/SKILL.md`, PRESETS),
      [POLICY]: `version: 1\npackages: { catalog: ./lint/catalog }\nextends: [catalog/team]\n${scopes}`,
    });
    // The rule that has the example is off at the first path, so nothing is promised there.
    expect((await validateLintSource(root, POLICY)).promises).toEqual([]);
    expect(only(await at(".skillset/skills/b/SKILL.md")).state).toBe("holds");
  });

  test("names a missing fact of a package that an extended policy declares", async () => {
    const root = await workspace({
      [MANIFEST]: "version: 1\nnamespace: catalog\nrules:\n  catalog/few:\n    subject: skill\n    count: codeBlockCount\n    max: 3\n    severity: warning\n    message: Too many\n    examples: []\n",
      "team.yaml": "version: 1\npackages: { catalog: ./lint/catalog }\n",
      [POLICY]: "version: 1\nextends: [./team.yaml]\n",
    });
    const report = await validateLintSource(root, POLICY);
    expect(report.status).toBe("invalid");
    expect(report.missingFacts).toMatchObject([{ name: "codeBlockCount", ruleId: "catalog/few" }]);
  });

  test("locates a wrong example and a broken policy as a draft's are", async () => {
    const wrong = catalog("").replace("description: null }, expect: finding", "description: null }, expect: pass");
    const root = await workspace({ [MANIFEST]: `${wrong}`, [POLICY]: "version: 1\npackages: { catalog: ./lint/catalog }\n" });
    expect((await validateLintSource(root, POLICY)).errors[0]).toMatchObject({ file: MANIFEST, where: expect.stringContaining("rules.catalog/described.examples") });
    const loud = await workspace({ [POLICY]: "version: 1\nrules:\n  skill/body-lines: loud\n" });
    expect(await validateLintSource(loud, POLICY)).toMatchObject({ errors: [{ file: POLICY, line: 3 }], kind: "policy", status: "invalid" });
    expect((await validateLintSource(await workspace({}), POLICY)).errors).toEqual([{ file: POLICY, message: `${POLICY} does not exist` }]);
  });
});

describe("a promise in a trial", () => {
  const DRAFT = "drafts/short.yaml";
  const trial = async (policy: string) => {
    const root = await workspace({
      [DRAFT]: "version: 1\npackages: { catalog: ../lint/catalog }\nrules:\n  catalog/described: warning\n  skill/description-budget: { max: 300 }\n",
      [MANIFEST]: catalog(", promise: policy"),
      [POLICY]: `version: 1\n${policy}`,
    });
    return previewLintDraft(await loadBuildGraph(root), { draftPath: DRAFT });
  };

  test("blocks a draft that breaks it", async () => {
    const report = await trial("");
    expect(report.status).toBe("blocked");
    expect(report.blocked).toEqual([{ code: "broken-promise", message: expect.stringContaining("skill/description-budget reports it") }]);
    expect(only(report.promises).state).toBe("conflict");
  });

  test("does not block a draft for a promise that the policy breaks already", async () => {
    const report = await trial("packages:\n  catalog: ./lint/catalog\nrules:\n  skill/description-budget: { max: 350 }\n");
    expect(only(report.promises).state).toBe("conflict");
    expect(report).toMatchObject({ blocked: [], status: "ready" });
  });
});
